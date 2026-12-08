// A terminal the pty daemon hosts (desk-ptyd), drawn with xterm.js in the conversation panel's frame:
// its output streams from GET /api/events?terminal=<id>, the last 256 KB first, so a reopened panel shows
// what ran before; keystrokes go to /stdin in the order typed, and the panel's size to /resize.
import { useCallback, useEffect, useRef, useState } from 'react';
import { reloadApp } from './kept.js';
import { Button } from './system.jsx';

const RESIZE_MS = 60;
const bytes = (b64) => Uint8Array.from(atob(b64 ?? ''), (c) => c.charCodeAt(0));
const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };

// xterm.js in `el`, in the app's mono font and colours. -> { write(bytes), onData(fn), fit() -> { cols, rows }, focus(), dispose() }
export async function xterm(el) {
  const [{ Terminal }, { FitAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit'), import('@xterm/xterm/css/xterm.css')]);
  const css = getComputedStyle(el);
  const v = (n) => css.getPropertyValue(n).trim();
  const term = new Terminal({ fontFamily: v('--font-mono'), fontSize: 12.5, cursorBlink: true,
    theme: { background: v('--background'), foreground: v('--foreground'), cursor: v('--foreground'), selectionBackground: v('--muted') } });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(el);
  // The DOM renderer sizes its rows in a <style> element, which the app's CSP refuses; WebGL draws to a canvas.
  try {
    const { WebglAddon } = await import('@xterm/addon-webgl');
    const gl = new WebglAddon();
    gl.onContextLoss(() => gl.dispose());
    term.loadAddon(gl);
  } catch { /* no WebGL: the DOM renderer stays */ }
  return {
    write: (data) => term.write(data),
    onData: (fn) => term.onData(fn),
    fit: () => { fit.fit(); return { cols: term.cols, rows: term.rows }; },
    focus: () => term.focus(),
    dispose: () => term.dispose(),
  };
}

// The terminals GET /api/terminals lists: { available, items }, `available` null until read and false
// when the server could not say.
export function useTerminals(get) {
  const [s, setS] = useState({ available: null, items: [] });
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const r = await get('/api/terminals');
        if (r.status !== 200) throw new Error(String(r.status));
        const d = await r.json();
        if (live) setS({ available: d?.available === true, items: Array.isArray(d?.items) ? d.items : [] });
      } catch { if (live) setS({ available: false, items: [] }); }
    })();
    return () => { live = false; };
  }, [get]);
  return s;
}
// The running terminal a skill opened about `ticket` in repo `slug`, newest first, or null.
export const liveTerminal = (items, slug, ticket) => (ticket ? items.filter((t) => t.repo === slug && t.ticket === ticket && t.state === 'running')
  .sort((a, b) => Date.parse(b.startedAt ?? 0) - Date.parse(a.startedAt ?? 0))[0] ?? null : null);
const terminalTitle = (t) => [t.ticket, t.skill && `/${t.skill}`].filter(Boolean).join(' · ') || 'Terminal';

const LOST = "This view lost its live connection to the terminal. The terminal itself may still be running.";
const UNLOADED = "Desk was updated since this window opened, so it can't draw the terminal. Reload Desk to see it. The terminal itself is still running.";
const GONE ="Desk's terminal service stopped, so this terminal ended with it.";

// One terminal. `onClose` closes the panel and leaves the terminal running; `onAgain` starts the skill afresh.
export function TerminalPanel({ t, get, onClose = null, onAgain = null, Events = globalThis.EventSource, open = xterm, reload = reloadApp }) {
  const box = useRef(null);
  const [unloaded, setUnloaded] = useState(false);
  const [state, setState] = useState(t.state ?? 'running');
  const [code, setCode] = useState(t.code ?? null);
  const [lost, setLost] = useState(false);
  const [gone, setGone] = useState(false);
  const [error, setError] = useState(null);
  const [again, setAgain] = useState(0);

  const post = useCallback(async (path, body) => {
    try {
      const r = await get(`/api/terminals/${encodeURIComponent(t.id)}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return r.status;
    } catch { return 0; }
  }, [get, t.id]);

  useEffect(() => {
    let live = true, ended = false, es = null, ro = null, timer = null, tm = null, sent = Promise.resolve(), size = null;
    setLost(false); setGone(false);
    (async () => {
      // xterm.js loads on first use. A failed load (a build swapped since this window opened deletes its
      // file, and the browser keeps the failure) needs the window reloaded; the terminal keeps running.
      try { tm = await open(box.current); } catch { if (live) setUnloaded(true); return; }
      if (!live) { tm.dispose(); return; }
      // Each batch of keystrokes waits for the one before it, so they reach Claude in the order typed.
      tm.onData((data) => {
        sent = sent.then(async () => {
          const s = await post('stdin', { data });
          if (s !== 202 && s !== 409 && live) setError(s ? `Desk's server didn't pass that on to the terminal (${s}).` : "Desk's server didn't answer, so what you typed didn't reach the terminal.");
        });
      });
      const resize = () => {
        const s = tm.fit();
        if (!s || (size && size.cols === s.cols && size.rows === s.rows)) return;
        size = s;
        post('resize', s);
      };
      if (typeof ResizeObserver !== 'undefined') {
        ro = new ResizeObserver(() => { clearTimeout(timer); timer = setTimeout(resize, RESIZE_MS); });
        ro.observe(box.current);
      }
      resize();
      if (Events) {
        es = new Events(`/api/events?terminal=${encodeURIComponent(t.id)}`);
        es.addEventListener('backfill', (m) => {
          const d = parse(m.data);
          if (!d) return;
          tm.write(bytes(d.scrollback));
          setState(d.state ?? 'running'); setCode(d.code ?? null);
        });
        es.addEventListener('data', (m) => { const d = parse(m.data); if (d?.data) tm.write(bytes(d.data)); });
        es.addEventListener('exit', (m) => { const d = parse(m.data); setState('exited'); setCode(d?.code ?? null); });
        es.addEventListener('gone', () => { ended = true; es.close(); if (live) setGone(true); });
        // A dropped stream, or one the server refused (it is then already closed), loses the view.
        es.onerror = () => { if (!live || ended) return; ended = true; es.close(); setLost(true); };
      }
      tm.focus();
    })();
    return () => { live = false; es?.close(); ro?.disconnect(); clearTimeout(timer); tm?.dispose(); };
  }, [t.id, Events, open, post, again]);

  const running = state === 'running' && !gone && !lost && !unloaded;
  const title = terminalTitle(t);
  const status = gone ? 'Ended' : lost || unloaded ? 'Disconnected' : running ? 'Running' : 'Ended';
  return (
    <section aria-label={title} className="flex h-full min-h-0 w-full flex-col text-[13px]" data-terminal-panel={t.id}>
      <header className="flex items-center gap-2 border-b border-border px-5 py-3">
        <span aria-hidden="true" className={running ? 'text-run' : 'text-muted-fg'}>●</span>
        <h2 className="truncate text-base font-semibold tracking-tight">{title}</h2>
        <span className="text-muted-fg">{status}</span>
        {onClose && <span className="ml-auto"><Button variant="ghost" onClick={onClose} title={running ? 'Close the panel. The terminal keeps running.' : 'Close'}>Close</Button></span>}
      </header>
      <div ref={box} role="application" aria-label={`Terminal: ${title}`} className="min-h-0 flex-1 bg-background px-2 py-2" data-terminal="" />
      {error && <p role="alert" className="mx-5 my-2 rounded-md border border-fail-bd bg-fail-bg px-3 py-2">{error}</p>}
      {unloaded ? (
        <div role="alert" className="flex flex-col gap-2 border-t border-border px-5 py-3" data-unloaded="">
          <span>{UNLOADED}</span>
          <span><Button onClick={reload}>Reload Desk</Button></span>
        </div>
      ) : gone ? (
        <div role="alert" className="flex flex-col gap-2 border-t border-border px-5 py-3" data-gone="">
          <span>{GONE}</span>
          {onAgain && <span><Button onClick={onAgain}>Start again</Button></span>}
        </div>
      ) : lost ? (
        <div role="alert" className="flex flex-col gap-2 border-t border-border px-5 py-3" data-lost="">
          <span>{LOST}</span>
          <span><Button onClick={() => setAgain((n) => n + 1)}>Reconnect</Button></span>
        </div>
      ) : state === 'exited' ? (
        <div role={code ? 'alert' : 'status'} className="flex flex-col gap-2 border-t border-border px-5 py-3" data-exited="">
          <span>{code ? `Claude stopped unexpectedly (exit ${code}). Its output is above.` : `${t.skill ? `/${t.skill}` : 'Claude'} finished. Its output is above.`}</span>
          {onAgain && <span><Button onClick={onAgain}>Start again</Button></span>}
        </div>
      ) : null}
    </section>
  );
}
