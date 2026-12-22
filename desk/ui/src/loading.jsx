// One presentation for pending, fresh, old and unanswered reads. Space stays before ink appears.
import { useEffect, useState } from 'react';
import { useQuery, skipToken } from '@tanstack/react-query';
import { client, fallbackOf, FRESH_MS, readAgain, refusal, usePresented } from './resources.js';
import { clock } from './system.jsx';
import { useNow } from './usage-figures.js';

export function useDelay(pending, ms = 300) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    setShown(false);
    if (!pending) return undefined;
    const timer = setTimeout(() => setShown(true), ms);
    return () => clearTimeout(timer);
  }, [pending, ms]);
  return pending && shown;
}

// Resolves once every face the stylesheet declares is loaded, or after `waitMs` where one does not load.
// A face that loads after the first frame re-flows every line drawn in it.
export function fontsReady(fonts = globalThis.document?.fonts, waitMs = 300) {
  if (!fonts?.load) return Promise.resolve();
  // One load per family, weight and style: a face's subsets share them, and only the one the text needs loads.
  const faces = new Set(Array.from(fonts, (f) => `${f.style} ${f.weight} 13px "${f.family.replace(/["']/g, '')}"`));
  let timer;
  return Promise.race([Promise.all([...faces].map((f) => fonts.load(f))), new Promise((ok) => { timer = setTimeout(ok, waitMs); })])
    .catch(() => {}).then(() => { clearTimeout(timer); });
}

// Whether to draw what sits under a part only the snapshot gives a size to. On a first load with none saved
// it waits for the snapshot, at most 3 s, rather than be pushed down when it lands.
export function useSized(snapshot) {
  const late = useDelay(!snapshot, 3000);
  return !!snapshot || late;
}

// How many repos a snapshot names, with a batch or without: the rows a list of every repo holds until it is read.
export const repoCount = (snapshot) => new Set([...(snapshot?.repos ?? []).map((r) => r.name), ...(snapshot?.no_batch ?? [])]).size;

export const isStale = (at, now = Date.now()) => at != null && now - new Date(at).getTime() > FRESH_MS;

export function Hold({ pending = true, className = '', style, children }) {
  const shown = useDelay(pending);
  return <span data-hold="" aria-busy={pending || undefined} className={`desk-hold ${className}`} style={style}>
    {pending ? <span data-placeholder="" aria-hidden="true" className="desk-placeholder" style={{ visibility: shown ? 'visible' : 'hidden' }} /> : children}
  </span>;
}

export function FieldError({ source = 'The source', error, retry, role = 'alert' }) {
  return <span role={role} className="text-[12.5px] text-fail">{error || `${source} did not answer.`}{retry && <> <button type="button" className="underline" onClick={retry}>Try again</button></>}</span>;
}

// A pending part's place with no value to show: a dash and the inline error line beside it.
export function Unanswered({ error, source, retry, role, className = '' }) {
  return <p className={`m-0 flex items-baseline gap-2 text-[13px] ${className}`}><span aria-hidden="true">—</span><FieldError error={error} source={source} retry={retry} role={role} /></p>;
}

// When a value shown was read: "◌ As of hh:mm" once it is older than its freshness window (`stale`),
// then, where the last read went unanswered, why (`why`, else "<source> did not answer") and Try again.
// `children` follow it, for a screen's own action (the Inbox's Check now).
export function AsOf({ at, source = 'The source', failed = false, why, retry, stale = true, children }) {
  return <span data-as-of="" className="inline-flex shrink-0 gap-1.5 font-mono text-xs font-normal whitespace-nowrap text-muted-fg">
    <span>{stale ? '◌ ' : ''}As of {clock(at)}{failed && <> · {why ?? `${source} did not answer`}{retry && <> · <button type="button" className="underline" onClick={retry}>Try again</button></>}</>}</span>{children}
  </span>;
}

export function Field({ value, pending = false, error, source, retry, width = '8ch', children }) {
  const has = value != null;
  return <span className="desk-field" style={{ width }}>
    <Hold pending={pending && !has} className="w-full">{has ? children ?? value : '—'}</Hold>
    {error && !has && <FieldError source={source} error={error} retry={retry} />}
  </span>;
}

// A pane's header: its title at once, then what the caller puts beside it (a ResourceStamp).
export function PaneHead({ title, children }) {
  return <header className="flex min-h-14 shrink-0 items-center gap-3 border-b border-border px-5">
    <h1 className="text-lg font-semibold tracking-tight">{title}</h1>{children}
  </header>;
}

// A section header's stamp for a read: nothing while fresh, "◌ As of" once old or unanswered with a value
// kept, the inline error with nothing kept (no live-region role: the pane's own error line announces it,
// once), and "Asking <source>…" after 3 s with nothing kept. With `aged` false the value's age is the
// screen's own stamp (`children`, drawn whenever this has nothing to say), so the two never show at once.
export function ReadStamp({ pending = false, has = false, at, error, source = 'The source', retry, aged = true, children = null }) {
  const slow = useDelay(pending && !has, 3000);
  // Moved on every second, so a stamp crosses its freshness window without another read.
  const now = useNow(1000);
  return <span className="desk-read-stamp">
    {has && at && (error || (aged && isStale(at, now))) ? <AsOf at={at} source={source} failed={!!error} retry={retry} />
      : error && !has ? <FieldError source={source} error={error} retry={retry} role={null} />
        : slow ? <span role="status" className="text-xs text-muted-fg">Asking {source}…</span> : children}
  </span>;
}

// Observe the pane's read without starting another one. A refusal the server gave (its own words) is the
// pane's to show, so the stamp says nothing over it. `retry` is for a screen that reads `url` itself, which
// readAgain cannot reach (it has no query of its own here).
export function ResourceStamp({ url, source = 'Desk', retry, aged, className = '', children = null }) {
  const q = usePresented(useQuery({ queryKey: [url], queryFn: skipToken }, client), url);
  const data = q.data;
  if (refusal(data)) return <span className={`desk-resource-stamp ${className}`}>{children}</span>;
  return <span className={`desk-resource-stamp ${className}`}><ReadStamp has={!!data?.ok} pending={q.isFetching} at={data?.body?.as_of ?? data?.body?.generated_at ?? q.dataUpdatedAt}
    error={q.isError || data?.kept || (source === 'GitHub' && fallbackOf(data)) ? `${source} did not answer.` : null}
    source={source} retry={retry ?? (() => readAgain(url))} aged={aged}>{children}</ReadStamp></span>;
}
