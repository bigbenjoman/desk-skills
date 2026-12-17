// The read the ticket page and Usage & costs share.
import { useCallback, useMemo } from 'react';
import { useMoved } from './connection.jsx';
import { useResource } from './resources.js';

// GET `url`'s JSON, read again when `deps` change or on refresh(), none while `url` is null: [read,
// refresh, kept], read null until the first answer for this url. A refused read is failed(its message,
// else ''), and no answer failed(null, the last read of this url, else null). The answer the window
// already holds (resources.js), a saved one included, is drawn until the server's replaces it. With
// `keep`, the answer for the url before stays while the new url is read, and `kept` is true meanwhile.
export function useRead(get, url, failed, deps, { keep = false } = {}) {
  const again = useMoved(...deps);
  const { data, isError, isPlaceholderData, refetch } = useResource(get, url, again, { keep });
  const read = useMemo(() => {
    if (!url) return null;
    const answer = (d) => (d.ok ? d.body : failed(String(d.error ?? '')));
    if (isError) return failed(null, data ? answer(data) : null);
    return data ? answer(data) : null;
  }, [url, data, isError]);
  const refresh = useCallback(() => { if (url) refetch(); }, [url, refetch]);
  return [read, refresh, isPlaceholderData && read != null];
}
