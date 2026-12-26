// Health's Restart Desk: the memory Desk's server and app hold now, and the one button that restarts both
// to free it. The server says whether it may restart (desk/bin/desk-ui-restart.mjs); what a restart would
// lose, a conversation's running turn or text not sent, is confirmed first; and Desk.app opens again on
// Health once the server has gone (desk/shell/app.mjs desk:restart). A refusal or a failure is a dialog,
// so neither moves a row, and is said on whichever screen is open by then: launchd can take seconds.
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { expectRestart } from './connection.jsx';
import { hasUnsent } from './kept.js';
import { WriteButton, WriteDialog } from './system.jsx';
import { plural } from './words.js';

const ROUTE = '/api/restart';
const EVERY_MS = 10_000;
const NO_ANSWER = "Desk's server didn't answer. Try again.";
const NOT_GONE = "Desk's server is still running, so nothing restarted. Try again.";
const OLD_APP = "This copy of Desk is older than its server and can't restart itself. Quit Desk and open it again.";

// { status, body } from the server, status 0 when it does not answer.
async function ask(get, options) {
  try { const r = await get(ROUTE, options); return { status: r.status, body: await r.json().catch(() => null) }; } catch { return { status: 0, body: null }; }
}

// { busy, press }: whether a restart is under way, and the button's action.
const Restart = createContext({ busy: false, press: () => {} });

// Around every screen, so a restart and its dialog outlast the one it was asked for on. `asking` is the
// dialog open: { turns, text } to confirm, { why } a restart did not happen, or null.
export function RestartDesk({ get, desk, children }) {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(null);

  const stop = (next) => { setBusy(false); setAsking(next); };
  const restart = async (lost) => {
    setAsking(null);
    setBusy(true);
    const r = await ask(get, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lose_turns: lost.turns > 0 }) });
    // A turn that started since the last read is confirmed too.
    if (r.body?.error?.code === 'turn') return stop({ turns: (await ask(get)).body?.turns || 1, text: lost.text });
    if (r.status !== 202) return stop({ why: r.body?.error?.message ?? NO_ANSWER });
    expectRestart(true);
    if (await Promise.resolve(desk.restart()).catch(() => false)) return undefined; // the app is quitting
    expectRestart(false);
    return stop({ why: (await ask(get)).body?.failed ?? NOT_GONE });
  };
  const press = async () => {
    if (busy) return undefined;
    if (!desk?.restart) return setAsking({ why: OLD_APP });
    setBusy(true);
    const { status, body } = await ask(get);
    if (status !== 200) return stop({ why: body?.error?.message ?? NO_ANSWER });
    if (body.refused) return stop({ why: body.refused.message });
    const lost = { turns: body.turns, text: hasUnsent() };
    return lost.turns || lost.text ? stop(lost) : restart(lost);
  };
  return (
    <Restart.Provider value={{ busy, press }}>
      {children}
      {asking && <RestartDialog asking={asking} confirm={() => restart(asking)} close={() => setAsking(null)} />}
    </Restart.Provider>
  );
}

// Never disabled while it restarts (`press` then does nothing), so a dialog that follows gives it the focus back.
export function RestartButton({ place }) {
  const { busy, press } = useContext(Restart);
  return <WriteButton variant="outline" data-place={place} aria-busy={busy || undefined} onClick={press}>{busy ? 'Restarting…' : 'Restart Desk'}</WriteButton>;
}

// { server, app }: what each holds now in MB, undefined until read, null where it can't be.
export function useHeld(get, desk = globalThis.window?.desk) {
  const [held, setHeld] = useState({});
  const from = useRef(get);
  from.current = get;
  useEffect(() => {
    let live = true;
    const read = async () => {
      const [server, app] = await Promise.all([ask(from.current), Promise.resolve(desk?.memory?.()).catch(() => null)]);
      if (live) setHeld({ server: server.body?.server_mb ?? null, app: app ?? null });
    };
    read();
    const timer = setInterval(read, EVERY_MS);
    return () => { live = false; clearInterval(timer); };
  }, []);
  return held;
}

const figure = (name, mb) => `${name} ${mb === undefined ? '…' : mb === null ? 'not measured' : `${mb} MB`}`;
export const heldLine = ({ server, app }) => `${figure('Server', server)} · ${figure('app', app)}`;

function RestartDialog({ asking, confirm, close }) {
  const { why, turns, text } = asking;
  return (
    <WriteDialog role="alertdialog" name="restart" title={why ? "Desk didn't restart" : 'Restart Desk?'} keep={why ? 'Close' : 'Keep working'} onClose={close}
      action={!why && <WriteButton variant="primary" onClick={confirm}>Restart Desk</WriteButton>}
      body={why ? <p className="break-words">{why}</p> : (
        <div className="flex flex-col gap-1.5">
          {turns > 0 && <p>{turns === 1 ? 'A conversation has a turn running. That turn will be lost.' : `${plural(turns, 'conversation')} have a turn running. Those turns will be lost.`}</p>}
          {text && <p>You have an Inbox answer typed but not sent. That text will be lost.</p>}
          <p>Workers, supervisors and open terminals keep running.</p>
        </div>
      )} />
  );
}
