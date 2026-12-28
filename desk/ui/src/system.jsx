// The bodies the window shows in place of Desk while it cannot show Desk: the server down, the window
// not signed in, desk not installed, and no repo set up yet; and the toast. Copy is screen-spec §2.7-2.10.
import { useEffect, useRef, useState } from 'react';
import { useWritesBlocked } from './connection.jsx';

const KICKSTART = 'launchctl kickstart -k gui/$(id -u)/com.desk-skills.ui';
const CLONE = 'git clone https://github.com/bigbenjoman/desk-skills && cd desk-skills && ./install.sh';
const DEFAULT_CHECKOUT = '~/studia/desk-skills';
// A path as the shell reads it back: quoted where it holds anything but plain path characters, with a
// leading ~/ left outside the quotes so the shell still expands it.
const shellPath = (p) => {
  const home = p.startsWith('~/') ? '~/' : '';
  const rest = p.slice(home.length);
  return home + (/^[A-Za-z0-9._/-]+$/.test(rest) ? rest : `'${rest.replaceAll("'", "'\\''")}'`);
};
// A write's result, from a write route's answer: exit 0 done, 10 nothing, 11 refused, else failed, with the
// command's output as written, or the server's reason when it ran nothing. `recorded` is a conversation's
// record, where the write answered one (a conversation's record route).
export async function resultOf(r) {
  let body = null;
  try { body = await r.json(); } catch { /* not JSON */ }
  const exit = body?.exit;
  const phase = exit === 0 ? 'done' : exit === 10 ? 'nothing' : exit === 11 ? 'refused' : 'failed';
  const message = body?.error?.message ?? ([body?.stdout, body?.stderr].filter(Boolean).join('\n').trim() || `Desk's server answered ${r.status}. See the server log.`);
  return { phase, out: typeof body?.stdout === 'string' ? body.stdout.replace(/\n$/, '') : '', message, code: body?.error?.code ?? null, recorded: body?.recorded ?? null,
    already: typeof body?.already === 'string' ? body.already : null };
}

// A snapshot's time as the window shows it, 10:06.
export const clock =(at) => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
// A time with its day, 3 Nov 10:06; today's as `today` then the clock, `today 10:06` by default.
export const dayClock = (at, today = 'today ') => {
  const d = new Date(at);
  return new Date().toDateString() === d.toDateString() ? `${today}${clock(at)}`
    : `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${clock(at)}`;
};
// A time with its weekday, Tue 08:00: a reset or a projection.
export const dayTime = (at) => `${new Date(at).toLocaleDateString('en-GB', { weekday: 'short' })} ${clock(at)}`;

export const BUTTON = {
  primary: 'border-primary bg-primary text-primary-fg',
  outline: 'border-border bg-background text-foreground',
  secondary: 'border-border bg-secondary text-secondary-fg',
  destructive: 'border-destructive bg-destructive text-destructive-fg',
  ghost: 'border-transparent bg-transparent text-foreground hover:bg-muted',
};
export function Button({ variant = 'secondary', className = '', ...props }) {
  return (
    <button type="button" {...props}
      className={`inline-flex h-7 shrink-0 items-center rounded-md border px-2.5 text-[13px] font-medium disabled:opacity-50 ${BUTTON[variant]} ${className}`} />
  );
}

// A button that changes something: off, with the reason as its tooltip, while writes are blocked. The
// tooltip sits on a wrapper because a disabled button gets no hover.
export function WriteButton({ disabled = false, ...props }) {
  const blocked = useWritesBlocked();
  return (
    <span className="inline-flex" title={blocked ?? undefined}>
      <Button {...props} disabled={disabled || !!blocked} />
    </span>
  );
}

// [copied, copy]: copy(text) puts it on the clipboard, and copied reads true for 1.5 s after.
export function useCopy() {
  const [copied, setCopied] = useState(false);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = (text) => {
    navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
    }, () => {});
  };
  return [copied, copy];
}

function Copy({ text }) {
  const [copied, copy] = useCopy();
  return <Button onClick={() => copy(text)} aria-label={`Copy ${text}`}>{copied ? 'Copied' : 'Copy'}</Button>;
}

export function Command({ text }) {
  return (
    <div className="flex items-center gap-2 rounded-md border border-border bg-muted py-2 pr-2 pl-3">
      <code className="flex-1 font-mono text-[12.5px] break-all select-all">{text}</code>
      <Copy text={text} />
    </div>
  );
}

function Card({ width = 'w-[520px]', children, ...props }) {
  return (
    <main className="flex h-full items-center justify-center bg-background p-10 text-foreground">
      <section {...props} className={`${width} flex flex-col gap-3.5 rounded-lg border border-border bg-card p-6 shadow-md`}>{children}</section>
    </main>
  );
}

// The server-down card's status line, which the banner over a page kept from before says too.
export const retryText = (left, attempt) => (left > 0 ? `Trying again in ${left} s… (attempt ${attempt})` : `Trying again… (attempt ${attempt})`);

// What the window says while it shows the copy it kept: the server-down card and banner, and restarting.
export const copyFrom = (snapshot) => (snapshot?.at ? `You're looking at the copy from ${clock(snapshot.at)}.` : '');

export function Unreachable({ snapshot, attempt, left, onRetry }) {
  return (
    <Card aria-labelledby="unreachable-title">
      <h2 id="unreachable-title" className="text-lg font-semibold tracking-tight">Desk can't reach its local server</h2>
      <p>
        The desk-ui server on 127.0.0.1:4823 isn't answering. Your queues are safe: workers and the supervisor keep running without it.
        {snapshot?.at && <> {copyFrom(snapshot)}</>}
      </p>
      <Command text={KICKSTART} />
      <div className="flex items-center gap-2.5 border-t border-border pt-3.5" role="status">
        <span className="flex-1 text-[13px] text-muted-fg tabular-nums">{retryText(left, attempt)}</span>
        <Button variant="primary" onClick={onRetry}>Try now</Button>
      </div>
    </Card>
  );
}

export function SignedOut({ checkout }) {
  return (
    <Card aria-labelledby="signed-out-title">
      <h2 id="signed-out-title" className="text-lg font-semibold tracking-tight">This window isn't signed in to Desk</h2>
      <p>Re-run install.sh in Terminal. It writes Desk's sign-in again, and this window signs in by itself.</p>
      <Command text={`cd ${shellPath(checkout || DEFAULT_CHECKOUT)} && ./install.sh`} />
    </Card>
  );
}

export function NotInstalled() {
  return (
    <Card width="w-[560px]" aria-labelledby="not-installed-title">
      <h2 id="not-installed-title" className="text-[17px] font-semibold">Desk isn't installed on this Mac yet.</h2>
      <p className="text-muted-fg">Install it, then reopen this window.</p>
      <Command text={CLONE} />
    </Card>
  );
}

// The git repos under ~/studia, each with Set up, which opens Terminal running /desk-setup there.
export function FirstRun({ found, open }) {
  const [busy, setBusy] = useState(null);
  const [note, setNote] = useState(null);
  const setUp = async (name) => {
    setBusy(name); setNote(null);
    let ok = false;
    try { ok = (await open(name)).status === 200; } catch { ok = false; }
    setBusy(null);
    setNote(ok ? { name, text: `Terminal is running /desk-setup in ${name}. This list goes once it's set up.` }
      : { name, text: `Terminal didn't open for ${name}. Try again, or run /desk-setup there yourself.`, failed: true });
  };
  return (
    <main className="flex h-full justify-center overflow-auto bg-background px-10 py-18 text-foreground">
      <section className="flex w-[640px] flex-col gap-4.5" aria-labelledby="first-run-title">
        <div className="flex flex-col gap-1.5">
          <h2 id="first-run-title" className="text-2xl font-semibold tracking-tight">Set up desk in your first repo</h2>
          <p className="text-muted-fg">
            {found.length
              ? `Desk found ${found.length} git ${found.length === 1 ? 'repo' : 'repos'} under ~/studia. Set up opens Terminal running /desk-setup in that folder.`
              : 'Desk found no git repos under ~/studia. Clone one there, then reopen this window.'}
          </p>
        </div>
        {found.length > 0 && (
          <ul className="overflow-hidden rounded-lg border border-border bg-card">
            {found.map((r, i) => (
              <li key={r.name} className={`flex flex-col gap-1 px-4 py-3 ${i ? 'border-t border-border' : ''}`}>
                <div className="flex items-center gap-3">
                  <div className="flex flex-1 flex-col">
                    <span className="font-medium">{r.name}</span>
                    <span className="font-mono text-xs text-muted-fg">{r.path}</span>
                  </div>
                  <WriteButton variant={i === 0 ? 'primary' : 'outline'} disabled={busy !== null} onClick={() => setUp(r.name)}
                    aria-label={`Set up ${r.name}`}>
                    {busy === r.name ? 'Opening…' : 'Set up'}
                  </WriteButton>
                </div>
                {note?.name === r.name && <p role={note.failed ? 'alert' : 'status'} className={`text-[13px] ${note.failed ? 'text-fail' : 'text-muted-fg'}`}>{note.text}</p>}
              </li>
            ))}
          </ul>
        )}
        <p className="text-[13px] text-muted-fg">Desk only acts in repos you set up.</p>
      </section>
    </main>
  );
}

// A dialog's behaviour: [box, backdrop], the ref of the dialog itself and the props of the overlay around it. The
// control `first` selects has the focus as it opens, and whatever had it before has it back once it closes. Tab goes
// from its last control to its first, and back; Esc or a press outside closes it. Keys pressed inside go no
// further, so the screen's own shortcuts stay off while it is open.
export function useDialog(first, onClose) {
  const box = useRef(null);
  const opener = useRef(document.activeElement);
  useEffect(() => {
    box.current?.querySelector(first)?.focus();
    const back = opener.current;
    return () => back?.focus?.();
  }, []);
  const onKeyDown = (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
    if (e.key !== 'Tab') return;
    const all = [...(box.current?.querySelectorAll('a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled)') ?? [])];
    const i = all.indexOf(document.activeElement);
    const to = e.shiftKey ? (i <= 0 ? all.at(-1) : null) : (i === all.length - 1 ? all[0] : null);
    if (to) { e.preventDefault(); to.focus(); }
  };
  return [box, { onKeyDown, onMouseDown: (e) => { if (e.target === e.currentTarget) onClose(); } }];
}

// The frame of a dialog about a write: `title` and `body`, `children` under them, then the safe button, `keep`,
// and `action`, the button that goes ahead, where there is one. The safe button has the focus, and Esc or it
// closes with nothing run. `name` starts the ids its title and body are read out by.
export function WriteDialog({ role = 'dialog', name, title, body, keep, action = null, onClose, children }) {
  const [box, backdrop] = useDialog('[data-safe]', onClose);
  return (
    <div {...backdrop} className="fixed inset-0 z-50 flex items-center justify-center bg-overlay">
      <div ref={box} role={role} aria-modal="true" aria-labelledby={`${name}-title`} aria-describedby={`${name}-body`}
        className="flex w-[480px] flex-col gap-3.5 rounded-[10px] border border-border bg-popover px-6 pt-5.5 pb-5 text-foreground shadow-lg">
        <h2 id={`${name}-title`} className="text-base font-semibold tracking-tight">{title}</h2>
        <div id={`${name}-body`} className="text-sm leading-[21px] text-muted-fg">{body}</div>
        {children}
        <div className="flex justify-end gap-2">
          <Button data-safe="" variant="outline" onClick={onClose}>{keep}</Button>
          {action}
        </div>
      </div>
    </div>
  );
}

// The app's one dialog for a write (screen-spec §9.4): a change for a whole batch or repo goes ahead only once
// `word` is typed exactly.
export function TypedConfirm({ title, body, word, keep, confirm, runs, onConfirm, onClose }) {
  const [typed, setTyped] = useState('');
  const ok = typed === word;
  const blocked = useWritesBlocked();
  const enter = (e) => { if (e.key === 'Enter') { e.preventDefault(); if (ok && !blocked) onConfirm(typed); } };
  return (
    <WriteDialog name="typed-confirm" title={title} body={body} keep={keep} onClose={onClose}
      action={<WriteButton variant="primary" disabled={!ok} onClick={() => onConfirm(typed)}>{confirm}</WriteButton>}>
      <label className="flex flex-col gap-1.5">
        <span className="text-xs font-medium">Type {word} to confirm</span>
        <input type="text" value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={enter} autoComplete="off" spellCheck={false}
          className="h-9 rounded-md border border-input bg-background px-2.5 font-mono text-[13px]" />
      </label>
      {runs && <div className="truncate font-mono text-[11.5px] leading-4 text-muted-fg" title={runs}>Runs: {runs}</div>}
    </WriteDialog>
  );
}

// An on/off switch: `locked` shows it but takes no flip. It keeps its place in the tab order, so a screen
// reader reaches it and says it is unavailable, then why: `note` is the id of the words beside it. One switch
// for several things is `on` 'mixed' while they differ, and has the role `checkbox`, as a switch has no mixed state.
export function Switch({ on, locked = false, label, note, title, role = 'switch', className = '', onFlip }) {
  const mixed = on === 'mixed';
  const track = on && !mixed ? 'bg-focus' : `bg-muted ring-1 ring-inset ${mixed ? 'ring-ring' : 'ring-border'}`;
  const knob = mixed ? 'translate-x-2 bg-ring' : `bg-background ${on ? 'translate-x-4' : ''}`;
  return (
    <button type="button" role={role} aria-checked={on} aria-label={label} aria-disabled={locked || undefined} aria-describedby={note} title={title}
      onClick={locked ? undefined : onFlip}
      className={`relative mt-px inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors motion-reduce:transition-none ${track} ${locked ? 'cursor-not-allowed opacity-60' : ''} ${className}`}>
      <span aria-hidden="true" className={`size-4 rounded-full shadow-sm transition-transform motion-reduce:transition-none ${knob}`} />
    </button>
  );
}

// With `ms` it dismisses itself after that long; with `onUndo` it offers Undo, and with `onRetry` Try again.
export function Toast({ text, onDismiss, onUndo = null, onRetry = null, failed = false, ms = 0 }) {
  useEffect(() => {
    if (!text || !ms) return undefined;
    const t = setTimeout(onDismiss, ms);
    return () => clearTimeout(t);
  }, [text, ms]);
  if (!text) return null;
  return (
    <div className="fixed right-4 bottom-4 z-30 flex max-w-[520px] items-center gap-3 rounded-lg border border-border bg-popover px-4 py-3 text-[13.5px] shadow-lg" role="status" data-toast="">
      <span className={failed ? 'text-fail' : 'text-done'} aria-hidden="true">{failed ? '✕' : '✓'}</span>
      <span>{text}</span>
      {onUndo && <Button variant="outline" onClick={onUndo}>Undo</Button>}
      {onRetry && <Button variant="outline" onClick={onRetry}>Try again</Button>}
      <Button variant="outline" onClick={onDismiss} aria-label="Dismiss">Dismiss</Button>
    </div>
  );
}

const BADGE = { done: 'bg-done-bg text-done ring-done-bd', needs: 'bg-needs-bg text-needs ring-needs-bd', fail: 'bg-fail-bg text-fail ring-fail-bd',
  muted: 'bg-muted text-muted-fg ring-border', outline: 'bg-background text-foreground ring-border', primary: 'bg-primary text-primary-fg ring-primary' };
export function Badge({ tone, children, ...rest }) {
  return <span {...rest} className={`inline-flex h-5 items-center gap-1 rounded-full px-2 text-[11.5px] font-medium whitespace-nowrap ring-1 ring-inset ${BADGE[tone]}`}>{children}</span>;
}
