// One GET read a screen shows, shared by Health and Decisions (Settings reads through connection.jsx's useRead).
import { useEffect, useState } from 'react';

const NOTHING = { data: null, failed: false, status: null, error: null };

// { data, failed, status, error } of GET `url`, read again when `url` or `again` changes.
// `data` is the decoded body of a 200, null until one comes. A new `url` starts empty; a read of the
// same `url` again keeps its last good `data` until the next one lands, and keeps it when that fails.
// A failed read sets `failed`, with `status` the server's answer (null when it gave none) and `error`
// its `error.message`, if it sent one.
export function useRead(get, url, again) {
  const [read, setRead] = useState({ url: null, ...NOTHING });
  useEffect(() => {
    if (!url) return undefined;
    let live = true;
    const fail = (status, error) => setRead((was) => ({ url, data: was.url === url ? was.data : null, failed: true, status, error }));
    (async () => {
      let r;
      try { r = await get(url); } catch { if (live) fail(null, null); return; }
      let body = null;
      try { body = await r.json(); } catch { /* a body that isn't JSON reads as no body */ }
      if (!live) return;
      if (r.status === 200 && body !== null) setRead({ url, data: body, failed: false, status: 200, error: null });
      else fail(r.status, body?.error?.message ?? null);
    })();
    return () => { live = false; };
  }, [get, url, again]);
  return read.url === url ? read : NOTHING;
}
