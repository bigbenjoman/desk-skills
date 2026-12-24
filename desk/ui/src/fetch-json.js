// The read the ticket page and Usage & costs share.
import { useCallback, useMemo } from 'react';
import { useMoved } from './connection.jsx';
import { readAgain, useResource } from './resources.js';

// GET `url`'s JSON, read again when `deps` change or on refresh(), none while `url` is null: [read,
// refresh, kept, fresh], read null until the first answer for this url. A refused read is failed(its message
// else '', its code), and no answer is the body held for this url, else failed(null). The answer the window
// already holds (resources.js), a saved one included, is drawn until the server's replaces it. With
// `keep`, the answer for the url before stays while the new url is read, and `kept` is true meanwhile.
// `fresh` is whether the server has answered since the screen opened, rather than the window's held answer.
export function useRead(get, url, failed, deps, { keep = false } = {}) {
  const again = useMoved(...deps);
  const { data, isError, isPlaceholderData, isFetchedAfterMount } = useResource(get, url, again, { keep });
  const read = useMemo(() => {
    if (!url) return null;
    const answer = (d) => (d.ok ? d.body : failed(String(d.error ?? ''), d.code ?? null));
    if (isError) return data?.ok ? data.body : failed(null);
    return data ? answer(data) : null;
  }, [url, data, isError]);
  const refresh = useCallback(() => { if (url) readAgain(url); }, [url]);
  return [read, refresh, isPlaceholderData && read != null, isFetchedAfterMount && !isError];
}
