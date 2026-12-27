// What the Models screen's pages share (models.jsx, models-compare.jsx, models-route.jsx, performance.jsx): their controls, table, credits and notices.
import { Hold } from './loading.jsx';
import { linkOf } from './models-catalogue.js';

export const CONTROL = 'h-[33px] rounded-md border border-border bg-background px-2.5 text-[13px] text-foreground';
export const BTN = `${CONTROL} inline-flex shrink-0 items-center px-3 font-medium hover:bg-muted disabled:opacity-50`;
export const GROUP = 'flex flex-wrap gap-1 rounded-lg border border-border bg-subtle p-[3px]';
const CHOICE = 'inline-flex min-h-[31px] items-center rounded-md px-3 text-[13px] font-medium no-underline';
export const chosen = (on) => `${CHOICE} ${on ? 'bg-primary text-primary-fg' : 'text-foreground hover:bg-muted'}`;
export const Sub = ({ children }) => <span className="block text-xs leading-[17px] font-normal text-muted-fg">{children}</span>;
const TAG = { good: 'bg-done-bg text-done', warn: 'bg-needs-bg text-needs', plain: 'bg-subtle text-muted-fg', none: 'text-muted-fg' };
export const Tag = ({ word, tone }) => <span data-verdict="" className={`inline-block rounded-[5px] px-[7px] py-0.5 text-xs leading-[17px] font-medium whitespace-nowrap ${TAG[tone]}`}>{word}</span>;

// It scrolls inside itself, both ways, so its header stays in sight at any width; a focused row is kept clear of
// that header.
export function Table({ label, min, children }) {
  return (
    <div role="region" aria-label={label} tabIndex={0} data-table="" className="max-h-[max(20rem,calc(100dvh-7rem))] scroll-pt-28 overflow-auto rounded-lg border border-border">
      <table className={`w-full border-separate border-spacing-0 text-[13px] leading-[19px] tabular-nums [&_tbody>tr:last-child>*]:border-b-0 ${min}`}>{children}</table>
    </div>
  );
}
export const Th = ({ width, right = false, sub, children }) => (
  <th scope="col" style={{ width }} className={`sticky top-0 z-10 border-b border-border bg-subtle p-2.5 align-bottom font-medium ${right ? 'text-right' : 'text-left'}`}>{children}{sub && <Sub>{sub}</Sub>}</th>
);
export const CELL = 'border-b border-border px-2.5 py-[11px]';

export function Site({ name, site }) {
  const to = linkOf(site, name);
  if (!to) return name;
  return <a href={to} title="Opens in your browser" className="text-focus underline underline-offset-2" onClick={(e) => { e.preventDefault(); window.desk?.openExternal?.(to); }}>{name}</a>;
}
export const Sites = ({ credits }) => credits.map((c, i) => <span key={c.site}>{i > 0 && (i === credits.length - 1 ? ' and ' : ', ')}<Site {...c} /></span>);

// What stands in for a part being read: `text`, then a bar for each of `bars`, its width in per cent, with `children` between.
export const Placeholder = ({ text, bars, children }) => (
  <div aria-busy="true">
    <p role="status" className="m-0 mb-3 text-[13px] text-muted-fg">{text}</p>{children}
    <div aria-hidden="true" className="flex flex-col gap-6 rounded-lg border border-border px-4 py-[22px]">{bars.map((w) => <Hold key={w} className="h-3.5" style={{ width: `${w}%` }} />)}</div>
  </div>
);

export function Notice({ title, children, action = null, ...data }) {
  return (
    <section {...data} className="rounded-lg border border-border bg-subtle px-5 py-15 text-center">
      <h2 className="m-0 mb-1.5 text-[17px] font-semibold tracking-tight">{title}</h2>
      <p className="mx-auto my-0 max-w-[46ch] text-[13px] text-muted-fg">{children}</p>
      {action && <div className="mt-3.5">{action}</div>}
    </section>
  );
}
