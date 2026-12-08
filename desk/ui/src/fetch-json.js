// The read the ticket page and Usage & costs share.
import { useCallback, useEffect, useRef, useState } from 'react';

// GET `url`'s JSON, read again when `deps` change or on refresh(), none while `url` is null: [read,
// refresh], read null until the first answer for this url. A refused read is failed(its message, else
// ''), and no answer failed(null, the last read of this url, else null): an answer for another url is
// never shown under this one. An answer still counts after a newer read of its url has gone out, so a
// read slower than its re-reads is shown; it never replaces a later one's answer.
export function useRead(get, url, failed, deps) {
  const [got, setGot] = useState(null);
  const [n, setN] = useState(0);
  const refresh = useCallback(() => setN((x) => x + 1), []);
  const sent = useRef(0);
  const taken = useRef(0);
  const wanted = useRef(url);
  wanted.current = url;
  useEffect(() => {
    if (!url) return;
    const mine = ++sent.current;
    const take = () => {
      if (wanted.current !== url || mine < taken.current) return false;
      taken.current = mine;
      return true;
    };
    (async () => {
      try {
        const r = await get(url);
        const body = await r.json();
        if (take()) setGot({ url, read: r.ok ? body : failed(String(body?.error?.message ?? '')) });
      } catch { if (take()) setGot((was) => ({ url, read: failed(null, was?.url === url ? was.read : null) })); }
    })();
  }, [get, url, n, ...deps]);
  return [got?.url === url ? got.read : null, refresh];
}
