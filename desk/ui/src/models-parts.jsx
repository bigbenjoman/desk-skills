// What the Models pages draw alike: a control, a button, a table and a notice.
export const CONTROL = 'h-[33px] rounded-md border border-border bg-background px-2.5 text-[13px] text-foreground';
export const BTN = `${CONTROL} inline-flex shrink-0 items-center px-3 font-medium hover:bg-muted disabled:opacity-50`;
export const CELL = 'border-b border-border px-2.5 py-[11px]';
export const Sub = ({ children }) => <span className="block text-xs leading-[17px] font-normal text-muted-fg">{children}</span>;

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

export function Notice({ title, children, action = null, ...data }) {
  return (
    <section {...data} className="rounded-lg border border-border bg-subtle px-5 py-15 text-center">
      <h2 className="m-0 mb-1.5 text-[17px] font-semibold tracking-tight">{title}</h2>
      <p className="mx-auto my-0 max-w-[46ch] text-[13px] text-muted-fg">{children}</p>
      {action && <div className="mt-3.5">{action}</div>}
    </section>
  );
}
