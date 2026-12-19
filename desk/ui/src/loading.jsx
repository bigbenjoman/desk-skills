// One presentation for pending, fresh, old and unanswered reads. Space stays before ink appears.
import { useEffect, useState } from 'react';
import { useQuery, skipToken } from '@tanstack/react-query';
import { client, FRESH_MS, readAgain, usePresented } from './resources.js';
import { clock } from './system.jsx';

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

export function Hold({ pending = true, className = '', style, children }) {
  const shown = useDelay(pending);
  return <span data-hold="" aria-busy={pending || undefined} className={`desk-hold ${className}`} style={style}>
    {pending ? <span data-placeholder="" aria-hidden="true" className="desk-placeholder" style={{ visibility: shown ? 'visible' : 'hidden' }} /> : children}
  </span>;
}

export function FieldError({ source = 'The source', error, retry, role = 'alert' }) {
  return <span role={role} className="text-[12.5px] text-fail">{error || `${source} did not answer.`}{retry && <> <button type="button" className="underline" onClick={retry}>Try again</button></>}</span>;
}

export function AsOf({ at, source = 'The source', failed = false, retry }) {
  return <span data-as-of="" className="shrink-0 font-mono text-xs font-normal text-muted-fg">
    ◌ As of {clock(at)}{failed && <> · {source} did not answer{retry && <> · <button type="button" className="underline" onClick={retry}>Try again</button></>}</>}
  </span>;
}

export function Field({ value, pending = false, error, source, retry, width = '8ch', children }) {
  const has = value != null;
  return <span className="desk-field" style={{ width }}>
    <Hold pending={pending && !has} className="w-full">{has ? children ?? value : '—'}</Hold>
    {error && !has && <FieldError source={source} error={error} retry={retry} />}
  </span>;
}

export function PaneHead({ title, children, ...status }) {
  return <header className="flex min-h-14 shrink-0 items-center gap-3 border-b border-border px-5">
    <h1 className="text-lg font-semibold tracking-tight">{title}</h1>{children}<ReadStamp {...status} />
  </header>;
}

export function ReadStamp({ pending = false, has = false, at, error, source = 'The source', retry, fresh = FRESH_MS, errorRole = 'alert' }) {
  const slow = useDelay(pending && !has, 3000);
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  return <span className="desk-read-stamp">
    {has && at && (error || now - new Date(at).getTime() > fresh) ? <AsOf at={at} source={source} failed={!!error} retry={retry} />
      : error && !has ? <FieldError source={source} error={error} retry={retry} role={errorRole} />
        : slow ? <span role="status" className="text-xs text-muted-fg">Asking {source}…</span> : null}
  </span>;
}

// Observe the pane's read without starting another one. A cold failure here takes no live-region
// role: the pane's own inline error line (AC6) announces it, so it is announced once.
export function ResourceStamp({ url, source = 'Desk', className = '' }) {
  const q = usePresented(useQuery({ queryKey: [url], queryFn: skipToken }, client), url);
  const data = q.data;
  const refused = data?.ok === false || data?.body?.error || ['error', 'auth'].includes(data?.body?.state);
  return <span className={`desk-resource-stamp ${className}`}><ReadStamp has={data?.ok && !refused} pending={q.isFetching} at={data?.body?.as_of ?? data?.body?.generated_at ?? q.dataUpdatedAt}
    error={q.isError || refused || data?.kept || (source === 'GitHub' && data?.body?.source === 'pass') ? `${source} did not answer.` : null}
    source={source} retry={() => readAgain(url)} errorRole={null} /></span>;
}
