// Usage & costs' subscription writes (screen-spec §11.4): a repo's subscription picked from its menu, a
// Claude subscription made the default, turned off or back on, or removed, and a new one added by its
// sign-in in Terminal. Each runs desk's own desk-env command through the server (POST /api/logins,
// POST /api/repos/<slug>/subscription), and a refusal shows desk's text as written. The cards and the
// repo table redraw from the change stream, which the server tells at once after a write that took.
import { useEffect, useRef, useState } from 'react';
import { Icon } from './icons.jsx';
import { Button, clock, Command, WriteButton } from './system.jsx';
import { defaultSub } from './usage-figures.js';
import { listed } from './words.js';

const CHECK_EVERY_MS = 5000;
const strip = (s) => String(s ?? '').replace(/\s+$/, '');

// A write's answer: { phase: done | refused | failed, out, message, body }. `message` is desk's own text.
async function resultOf(r) {
  let body = null;
  try { body = await r.json(); } catch { /* not JSON */ }
  const exit = body?.exit;
  const phase = exit === 0 ? 'done' : r.status === 409 ? 'refused' : 'failed';
  const message = body?.error?.message ?? (strip([body?.stderr, body?.stdout].filter(Boolean).join('\n')) || `Desk's server answered ${r.status}. See the server log.`);
  return { phase, out: strip(body?.stdout), message, body };
}
async function postJson(get, url, body, method = 'POST') {
  try {
    return await resultOf(await get(url, { method,headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
  } catch {
    return { phase: 'failed', out: '', message: "Desk couldn't reach its server, so nothing changed. Try again once it's back.", body: null };
  }
}

// The command line each write runs, as the screen shows it under the result.
const loginCommand = (op, name, rule) => `desk-env logins ${op} claude ${name}${rule ? ` ${rule}` : ''}`;
const subscriptionCommand = (slug, to) => `desk-env subscription set ${slug} ${to}`;

function Ran({ command, refused = false }) {
  return <div className="truncate font-mono text-[11.5px] leading-4 text-muted-fg" title={command} data-ran="">{`Ran: ${command}${refused ? ' · refused' : ''}`}</div>;
}

function Refusal({ title, children }) {
  return (
    <div role="alert" className="flex items-start gap-2 rounded-md border border-fail-bd bg-fail-bg px-3 py-2.5 text-[13px] leading-[19px]">
      <span className="mt-px text-fail"><Icon name="circle-x" size={14} /></span>
      <div className="flex min-w-0 flex-col gap-0.5"><b className="font-semibold">{title}</b><span className="break-words whitespace-pre-wrap">{children}</span></div>
    </div>
  );
}

// ---- a subscription card's actions ----

// desk's refusal to take away a subscription repos run on (logins.mjs pinnedOn).
const PINNED_ON = /\bruns? on claude \S+, by (?:their|its) config's Subscription row\b/;

// What each card action says while it runs, once it is refused, and the command it runs.
const ACTIONS = {
  default: { verb: 'make', title: (n) => `Couldn't make ${n} the default` },
  off: { verb: 'turn off', title: (n) => `Couldn't turn off ${n}` },
  unused: { verb: 'turn on', title: (n) => `Couldn't turn ${n} back on` },
  on: { verb: 'turn on', title: (n) => `Couldn't turn ${n} back on` },
  remove: { verb: 'remove', title: (n) => `Couldn't remove ${n}` },
};

// The inline confirm a card action asks first: Make default and Remove….
function Confirm({ title, body, runs, keep, confirm, destructive = false, onConfirm, onClose }) {
  const safe = useRef(null);
  useEffect(() => { safe.current?.focus(); }, []);
  return (
    <div role="group" aria-label={title} className="flex flex-col gap-2.5 rounded-md border border-border bg-subtle p-3"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <b className="text-[13.5px] font-semibold">{title}</b>
      <p className="text-[13px] leading-[19px] text-muted-fg">{body}</p>
      <div className="truncate font-mono text-[11.5px] leading-4 text-muted-fg" title={runs}>{`Runs: ${runs}`}</div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button ref={safe} variant="outline" onClick={onClose}>{keep}</Button>
        <WriteButton variant={destructive ? 'destructive' : 'primary'} onClick={onConfirm}>{confirm}</WriteButton>
      </div>
    </div>
  );
}

// What making `s` the default moves: the repos following the default go to it, pinned repos stay.
function defaultBody(s, subs) {
  const email = s.email ?? s.label;
  const following = (subs.repos ?? []).filter((r) => r.source === 'default').map((r) => r.name);
  const was = defaultSub(subs) ?? (subs.claude ?? []).find((x) => x.is_default) ?? null;
  return [
    following.length ? `${listed(following)} ${following.length > 1 ? 'run' : 'runs'} on the default, so ${following.length > 1 ? 'they move' : 'it moves'} to ${email} at their next pass.`
      : 'No repo runs on the default now.',
    'Pinned repos stay where they are.',
    was ? `${was.name} (${was.email ?? was.label}) becomes unused.` : null,
  ].filter(Boolean).join(' ');
}

// Make default · Turn off (Set to unused while off) · Remove…, under a Claude card. `write(op, rule)`
// runs one and answers with its result. The default set off is turned back on by making it the default
// again, as desk refuses any other rule for the default.
export function CardActions({ s, subs, write }) {
  const [asking, setAsking] = useState(null); // 'default' | 'remove'
  const [res, setRes] = useState(null); // { action, phase, message, command }
  const busy = res?.phase === 'busy';
  const go = async (action) => {
    setAsking(null);
    const op = action === 'off' || action === 'unused' ? 'set' : action === 'on' ? 'default' : action;
    const rule = op === 'set' ? action : undefined;
    const command = loginCommand(op, s.name, rule);
    setRes({ action, phase: 'busy', command });
    const r = await write({ op, tool: 'claude', name: s.name, ...(rule ? { rule } : {}) });
    setRes({ action, command, ...r });
  };
  return (
    <div className="flex flex-col gap-2.5" data-card-actions={s.name}>
      <div className="flex flex-wrap gap-2">
        {!s.is_default && <WriteButton variant="outline" disabled={busy} onClick={() => setAsking('default')}>Make default</WriteButton>}
        {s.off && s.is_default ? <WriteButton variant="outline" disabled={busy} onClick={() => go('on')}>Turn on</WriteButton>
          : s.off ? <WriteButton variant="outline" disabled={busy} onClick={() => go('unused')}>Set to unused</WriteButton>
          : <WriteButton variant="outline" disabled={busy} onClick={() => go('off')}>Turn off</WriteButton>}
        <WriteButton variant="outline" disabled={busy} onClick={() => setAsking('remove')}>Remove…</WriteButton>
      </div>
      {asking === 'default' && (
        <Confirm title={`Make ${s.name} the default Claude subscription?`} body={defaultBody(s, subs)} runs={loginCommand('default', s.name)}
          keep="Keep the current default" confirm={`Make ${s.name} the default`} onConfirm={() => go('default')} onClose={() => setAsking(null)} />
      )}
      {asking === 'remove' && (
        <Confirm title={`Remove ${s.name} from desk's list?`} body="Removing takes it out of desk's list only. Its folder and sign-in stay on this computer."
          runs={loginCommand('remove', s.name)} keep="Keep it" confirm={`Remove ${s.name}`} destructive onConfirm={() => go('remove')} onClose={() => setAsking(null)} />
      )}
      {res && <CardResult s={s} res={res} />}
    </div>
  );
}

function CardResult({ s, res }) {
  if (res.phase === 'busy') return <p className="text-[12.5px] text-muted-fg" role="status">{`Running: ${res.command}`}</p>;
  if (res.phase === 'done') {
    return (
      <div className="flex flex-col gap-1" role="status">
        {res.action === 'off' && <p className="text-[12.5px]">{`✓ ${s.name} is off: desk won't pick it for new work.`}</p>}
        {res.action === 'unused' && <p className="text-[12.5px]">{`✓ ${s.name} is unused: desk can pick it again.`}</p>}
        {res.action === 'on' && <p className="text-[12.5px]">{`✓ ${s.name} is on again as the default Claude subscription. New workers start on it from the next pass.`}</p>}
        {res.action === 'default' && <p className="text-[12.5px]">{`✓ ${s.name} is the default Claude subscription. New workers start on it from the next pass. Running and resumed workers stay on their current subscription.`}</p>}
        {res.action === 'remove' && <p className="text-[12.5px]">{`✓ ${s.name} is out of desk's list. Its folder and sign-in stay on this computer.`}</p>}
        <Ran command={res.command} />
      </div>
    );
  }
  const title = ACTIONS[res.action].title(s.name);
  // desk's refusal for a subscription repos are pinned to is said with the repos, as Usage shows them.
  // Any other refusal (the default, the last usable one) is desk's text as written.
  const pinned = res.phase === 'refused' && res.action === 'remove' && s.pinned.length && PINNED_ON.test(res.message);
  return (
    <div className="flex flex-col gap-1.5">
      <Refusal title={title}>
        {pinned ? `${listed(s.pinned)} ${s.pinned.length > 1 ? 'are' : 'is'} pinned to it. Pin ${s.pinned.length > 1 ? 'them' : 'it'} to another subscription first, then remove it.` : res.message}
      </Refusal>
      <Ran command={res.command} refused={res.phase === 'refused'} />
    </div>
  );
}

// ---- a repo's subscription menu ----

const ADD = 'add';
// The option value for a repo's subscription: the default, a pin by email, or the account it is pinned to
// that no subscription here has, which is shown and not offered.
const valueOf = (r) => (r.source === 'default' ? 'default' : r.known ? `pin:${r.email}` : 'here');

// The repo's "Runs on" cell as a menu: the visible cell is the screen's own (`children`), with the menu
// laid over it, so picking an option is one click and the cell reads as it always has.
export function RepoMenu({ r, subs, pick, onAdd, children }) {
  const def = defaultSub(subs);
  const pct = (s) => (s.reading?.seven_day ? `${s.reading.seven_day.pct}%` : '—');
  const usable = (subs.claude ?? []).filter((s) => s.email && !s.off);
  const off = (subs.claude ?? []).filter((s) => s.email && s.off);
  const value = valueOf(r);
  return (
    <span className="relative inline-flex items-center gap-1">
      {children}
      <span aria-hidden="true" className="text-muted-fg">▾</span>
      <select aria-label={`Subscription for ${r.name}`} value={value} disabled={r.unread}
        className="absolute inset-0 w-full cursor-pointer opacity-0 disabled:cursor-default"
        onChange={(e) => { const v = e.target.value; if (v === ADD) onAdd(); else if (v !== value) pick(v === 'default' ? 'default' : v.slice(4)); }}>
        <option value="default">{`This computer's default${def ? ` (${def.email ?? def.label})` : ''}`}</option>
        {usable.filter((s) => !s.is_default).map((s) => <option key={s.name} value={`pin:${s.email}`}>{`Pin to ${s.email} · ${s.name} · 7d ${pct(s)}`}</option>)}
        {off.map((s) => <option key={s.name} value={`pin:${s.email}`}>{`${s.email} · ${s.name} · off`}</option>)}
        {value === 'here' && <option value="here" disabled>{r.email}</option>}
        <option value={ADD}>Add subscription…</option>
      </select>
    </span>
  );
}

// What a pick says once it ran: the repo now on its subscription from its next pass, with Undo ⌘Z
// (`undo`, absent for an undo's own result); or desk's refusal as written.
export function PickResult({ res, undo }) {
  if (res.phase === 'busy') return <p className="text-[12.5px] text-muted-fg" role="status">{`Running: ${res.command}`}</p>;
  if (res.phase !== 'done') {
    return (
      <div className="flex flex-col gap-1.5">
        <Refusal title={`Couldn't change ${res.repo}'s subscription`}>{res.message}</Refusal>
        <Ran command={res.command} refused={res.phase === 'refused'} />
      </div>
    );
  }
  const next = res.body?.next_pass_at ? ` (${clock(res.body.next_pass_at)})` : '';
  const on = res.to === 'default' ? "this computer's default" : res.to;
  return (
    <div className="flex flex-col gap-1.5">
      <div role="status" className="flex items-center gap-2.5 rounded-md border border-done-bd bg-done-bg px-3 py-2 text-[13px]">
        <span aria-hidden="true" className="font-semibold text-done">✓</span>
        <span className="flex-1">{`${res.repo} now runs on ${on} from its next pass${next}.`}</span>
        {undo && <Button variant="outline" onClick={undo}>Undo <kbd className="ml-1.5 font-sans text-muted-fg">⌘Z</kbd></Button>}
      </div>
      <Ran command={res.command} />
    </div>
  );
}

// Picks for every repo: `pick(r, to, undoing)` runs one; `results` by repo slug; ⌘Z undoes the last
// pick that took while its result shows, so only while `shown` (the repo table is on screen).
export function useRepoPicks(get, shown = true) {
  const [results, setResults] = useState({});
  const [last, setLast] = useState(null); // slug of the pick ⌘Z undoes
  const pick = async (r, to, undoing = false) => {
    const prev = r.source === 'default' ? 'default' : r.email;
    const command = subscriptionCommand(r.slug, to);
    setResults((x) => ({ ...x, [r.slug]: { phase: 'busy', repo: r.name, to, command } }));
    const res = await postJson(get, `/api/repos/${encodeURIComponent(r.slug)}/subscription`, { to });
    setResults((x) => ({ ...x, [r.slug]: { ...res, repo: r.name, to, prev, command, undoing } }));
    setLast(res.phase === 'done' && !undoing ? r.slug : null);
  };
  const undo = (slug) => {
    const res = results[slug];
    if (!res || res.phase !== 'done' || res.undoing || !res.prev) return;
    pick({ slug, name: res.repo, source: res.to === 'default' ? 'default' : 'row', email: res.to }, res.prev, true);
  };
  useEffect(() => {
    if (!last || !shown) return undefined;
    const key = (e) => {
      // A select has no undo of its own, and the repo's menu keeps focus after a pick.
      const typing = /^(INPUT|TEXTAREA)$/.test(e.target?.tagName ?? '') || e.target?.isContentEditable;
      if (e.key === 'z' && (e.metaKey || e.ctrlKey) && !e.shiftKey && !typing) { e.preventDefault(); undo(last); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  return { results, pick, undo };
}

// ---- adding a subscription ----

const elapsed = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; };

// A Claude subscription being added: Desk opens Terminal on the next folder's sign-in once, when `start`
// is first true, then checks every 5 s while `start` holds, until it is signed in (added as unused), the
// wait runs out, or the sign-in fails. The Add subscription sheet and the Subscriptions tab's dialog both
// use it.   -> { add, state, open, check, waited, waitMin }
export function useClaudeAdd(get, now = () => Date.now(), start = true) {
  const [add, setAdd] = useState(null); // the server's { name, folder, command, then, opened, wait_ms }
  const [state, setState] = useState({ state: 'opening' });
  const [, setTick] = useState(0); // redraws the elapsed time with each check
  const started = useRef(now());
  const checking = useRef(false);
  const open = async () => {
    setState({ state: 'opening' });
    const r = await postJson(get, '/api/logins', { op: 'add', tool: 'claude' });
    if (r.phase !== 'done' && !r.body?.command) { setState({ state: 'failed', why: 'open', message: r.message }); return; }
    setAdd(r.body);
    started.current = now();
    setState({ state: 'waiting' });
  };
  const check = async () => {
    if (!add || checking.current) return;
    checking.current = true;
    const r = await postJson(get, '/api/logins', { op: 'check', name: add.name });
    checking.current = false;
    if (r.body?.state) setState(r.body);
    else setState({ state: 'failed', why: 'check', stderr: r.message });
  };
  // Once per mount, StrictMode's second run of the effect included: each add opens a Terminal.
  const once = useRef(false);
  useEffect(() => { if (!start || once.current) return; once.current = true; open(); }, [start]);
  useEffect(() => {
    if (!start || state.state !== 'waiting') return undefined;
    const t = setInterval(() => { setTick((n) => n + 1); check(); }, CHECK_EVERY_MS);
    return () => clearInterval(t);
  }, [start, state.state, add]);
  const waitMin = Math.round((add?.wait_ms ?? 600000) / 60000);
  return { add, state, open, check, waited: now() - started.current, waitMin };
}

// useClaudeAdd's command to run and where the sign-in has got to.
export function ClaudeAddBody({ c }) {
  return (
    <>
      {c.add && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium">{`Run this in Terminal, then type ${c.add.then ?? '/login'} in Claude Code`}</span>
          <Command text={c.add.command} />
          <span className="text-[12.5px] text-muted-fg">{c.add.opened ? 'Signing in happens in Terminal. Desk opens it for you.'
            : "Signing in happens in Terminal. Desk couldn't open it, so copy the command into Terminal yourself."}</span>
        </div>
      )}
      <AddState state={c.state} add={c.add} waited={c.waited} waitMin={c.waitMin} />
    </>
  );
}

// useClaudeAdd's buttons: Check now while it waits, Start again once it failed.
export function ClaudeAddActions({ c }) {
  if (c.state.state === 'waiting') return <WriteButton variant="primary" onClick={c.check}>Check now</WriteButton>;
  if (c.state.state === 'failed') return <WriteButton variant="primary" onClick={c.open}>Start again</WriteButton>;
  return null;
}

// The Add subscription sheet: a Claude subscription signed in from Terminal (useClaudeAdd).
export function AddSheet({ get, onClose, now = () => Date.now() }) {
  const c = useClaudeAdd(get, now);
  const box = useRef(null);
  useEffect(() => { box.current?.focus(); }, []);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-overlay" onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') onClose(); }}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="add-sub-title" data-add-sheet={c.state.state}
        className="flex w-[560px] flex-col gap-3.5 rounded-[10px] border border-border bg-popover px-6 pt-5.5 pb-5 text-foreground shadow-lg outline-none">
        <h2 id="add-sub-title" className="text-[17px] font-semibold tracking-tight">Add a subscription</h2>
        <ClaudeAddBody c={c} />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Close</Button>
          <ClaudeAddActions c={c} />
        </div>
      </div>
    </div>
  );
}

function AddState({ state, add, waited, waitMin }) {
  if (state.state === 'opening') return <p className="text-[13px] text-muted-fg" role="status">Opening Terminal…</p>;
  if (state.state === 'waiting') {
    return (
      <div className="flex flex-col gap-1.5">
        <div role="status" className="flex items-center gap-2.5 rounded-lg border border-border px-3.5 py-3">
          <span aria-hidden="true" className="inline-block size-3.5 animate-spin rounded-full border-2 border-border border-t-muted-fg" />
          <div className="flex flex-col">
            <span className="text-[13.5px] font-medium">Waiting for you to sign in…</span>
            <span className="text-[12.5px] text-muted-fg tabular-nums">{`Checking every 5 s · ${elapsed(waited)} so far · stops after ${waitMin} min`}</span>
          </div>
        </div>
        <div className="font-mono text-[11.5px] text-muted-fg">Runs: desk-env logins check</div>
      </div>
    );
  }
  if (state.state === 'signed-in') {
    return (
      <div className="flex flex-col gap-1.5">
        <div role="status" className="flex items-start gap-2.5 rounded-lg border border-done-bd bg-done-bg px-3.5 py-3 text-[13px]">
          <span className="mt-px text-done"><Icon name="circle-check" size={14} /></span>
          <div className="flex flex-col gap-1">
            <b className="font-semibold">Signed in</b>
            <dl className="grid grid-cols-[72px_1fr] gap-x-2 gap-y-0.5">
              <dt className="text-muted-fg">Account</dt><dd>{state.email ?? '—'}</dd>
              <dt className="text-muted-fg">Plan</dt><dd>{state.plan ?? '—'}</dd>
              <dt className="text-muted-fg">Folder</dt><dd className="font-mono text-[12px]">{state.folder}</dd>
            </dl>
          </div>
        </div>
        <span className="text-[12.5px] leading-[18px] text-muted-fg">It's added as unused: nothing runs on it until you make it the default or pin a repo to it.</span>
        {state.ran && <Ran command={state.ran} />}
      </div>
    );
  }
  const folder = state.folder ?? add?.folder ?? 'The new folder';
  const [title, text] = state.why === 'timeout' ? [`No sign-in after ${waitMin} minutes`, `${folder} isn't signed in yet. Run the command again, type /login, then check.`]
    : state.why === 'same' ? ([`Same account as ${state.same_as}`, `${state.name} is signed in to ${state.email}, which ${state.same_as} already uses. Sign in with a different account.`])
      : state.why === 'open' ? ["Couldn't start adding a subscription", state.message]
        : ["Couldn't add the subscription", strip([state.stderr, state.stdout].filter(Boolean).join('\n')) || `desk-env exited ${state.exit ?? 'with no code'}.`];
  return <Refusal title={title}>{text}</Refusal>;
}

export { postJson };
