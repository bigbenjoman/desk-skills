// The read the ticket page and Usage & costs share.
import { useCallback, useEffect, useState } from 'react';

// GET `url`'s JSON, read again when `deps` change or on refresh(), none while `url` is null: [read,
// refresh], read null until the first answer for this url. A refused read is failed(its message, else
// ''), and no answer failed(null, the last read of this url, else null): an answer for another url, or
// to a read `deps` or refresh() have since replaced, is never shown.
export function useRead(get, url, failed, deps) {
  const [got, setGot] = useState(null);
  const [n, setN] = useState(0);
  const refresh = useCallback(() => setN((x) => x + 1), []);
  useEffect(() => {
    if (!url) return undefined;
    let live = true;
    (async () => {
      try {
        const r = await get(url);
        const body = await r.json();
        if (live) setGot({ url, read: r.ok ? body : failed(String(body?.error?.message ?? '')) });
      } catch { if (live) setGot((was) => ({ url, read: failed(null, was?.url === url ? was.read : null) })); }
    })();
    return () => { live = false; };
  }, [get, url, n, ...deps]);
  return [got?.url === url ? got.read : null, refresh];
}
