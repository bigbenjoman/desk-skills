// The read the ticket page and Usage & costs share.
import { useCallback, useEffect, useState } from 'react';

// GET `url`'s JSON, read again when `deps` change or on refresh(), none while `url` is null: [read,
// refresh], read null until the first answer. A refused read is failed(its message, else ''), and no
// answer failed(null, the last read).
export function useRead(get, url, failed, deps) {
  const [read, setRead] = useState(null);
  const [n, setN] = useState(0);
  const refresh = useCallback(() => setN((x) => x + 1), []);
  useEffect(() => {
    if (!url) return undefined;
    let live = true;
    (async () => {
      try {
        const r = await get(url);
        const body = await r.json();
        if (live) setRead(r.ok ? body : failed(String(body?.error?.message ?? '')));
      } catch { if (live) setRead((was) => failed(null, was)); }
    })();
    return () => { live = false; };
  }, [get, url, n, ...deps]);
  return [read, refresh];
}
