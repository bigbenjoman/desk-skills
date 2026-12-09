// The Subscriptions tab's Add subscription dialog (board E6): its kind, then how it is added. An OpenCode
// Go subscription is named, written unused (POST /api/subscriptions, which answers its number and key
// file), and its key file checked every 10 s (GET /api/subscriptions/<n>) until OpenCode accepts the key,
// when Add <name> enables. A Claude one is signed in from Terminal (useClaudeAdd); a Codex one is added
// in desk-q, as desk-ui does not add one.
import { useEffect, useRef, useState } from 'react';
import { Icon } from './icons.jsx';
import { ClaudeAddActions, ClaudeAddBody, postJson, useClaudeAdd } from './subscription-writes.jsx';
import { Button, Command, useCopy, WriteButton } from './system.jsx';

export const KEY_CHECK_MS = 10_000;
// desk-ui.mjs GO_NAME: what desk-env takes as an OpenCode Go subscription's name.
const GO_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const KINDS = [['claude', 'Claude', 'Sign in from a terminal'], ['codex', 'Codex', 'Sign in from a terminal'], ['opencode-go', 'OpenCode Go', 'Save an API key']];
// A wall-clock time with its seconds, as "last checked" says it.
const clockSecs = (t) => new Date(t).toTimeString().slice(0, 8);

// GET /api/subscriptions/<n> for the Go subscription `sub` ({ n, name }) now and every KEY_CHECK_MS, while
// `sub` is set: { state: missing | accepted | refused | error | moved, why, row, at } once one answers.
// `moved` is a number that is no longer `sub`, as an add or a removal elsewhere renumbers them.
function useKeyCheck(get, sub) {
  const [check, setCheck] = useState(null);
  useEffect(() => {
    if (!sub) return undefined;
    let live = true;
    let busy = false;
    const run = async () => {
      if (busy) return;
      busy = true;
      let c;
      try {
        const r = await get(`/api/subscriptions/${sub.n}`);
        let body = null;
        try { body = await r.json(); } catch { /* not JSON */ }
        if (!r.ok) c = { state: 'error', why: body?.error?.message ?? `Desk's server answered ${r.status}` };
        else if (body?.kind !== 'opencode-go' || body?.name !== sub.name) c = { state: 'moved' };
        else c = { state: body.key?.state ?? 'error', why: body.key?.why ?? null, row: body };
      } catch { c = { state: 'error', why: "Desk couldn't reach its server" }; }
      busy = false;
      if (live) setCheck({ ...c, at: Date.now() });
    };
    run();
    const t = setInterval(run, KEY_CHECK_MS);
    return () => { live = false; clearInterval(t); };
  }, [get, sub]);
  return check;
}

function Refusal({ title, children }) {
  return (
    <div role="alert" className="flex items-start gap-2 rounded-md border border-fail-bd bg-fail-bg px-3 py-2.5 text-[13px] leading-[19px]">
      <span className="mt-px text-fail"><Icon name="circle-x" size={14} /></span>
      <div className="flex min-w-0 flex-col gap-0.5"><b className="font-semibold">{title}</b>{children && <span className="break-words whitespace-pre-wrap">{children}</span>}</div>
    </div>
  );
}

function Step({ n, children }) {
  return (
    <li className="grid grid-cols-[22px_1fr] items-start gap-2.5 leading-5">
      <span className="size-[22px] rounded-full bg-muted text-center text-xs leading-[22px] font-semibold">{n}</span>
      <div className="flex min-w-0 flex-col gap-1.5">{children}</div>
    </li>
  );
}

function KeyPath({ path }) {
  const [copied, copy] = useCopy();
  return (
    <div className="flex items-center gap-2 rounded-md border border-border bg-muted py-1.5 pr-1.5 pl-2.5" data-key-file="">
      <code className="flex-1 font-mono text-[12.5px] break-all select-all">{path}</code>
      <Button variant="outline" onClick={() => copy(path)}>{copied ? 'Copied' : 'Copy path'}</Button>
    </div>
  );
}

// What the last key check found, under the steps.
function KeyState({ check }) {
  if (check?.state === 'refused') {
    return <Refusal title="OpenCode refused this key: desk won't use it">{`${check.why ? `${check.why}. ` : ''}Save a new key in the file and desk checks it again.`}</Refusal>;
  }
  if (check?.state === 'moved') {
    return <Refusal title="The subscriptions changed while this was open">Close this and find it in the table.</Refusal>;
  }
  if (check?.state === 'accepted') {
    const r = check.row;
    const who = [r?.account && r.account !== r.name ? r.account : null, r?.plan_label].filter(Boolean).join(' · ');
    return (
      <div role="status" className="flex items-center gap-2.5 rounded-md border border-done-bd bg-done-bg px-3 py-2 text-[13px]">
        <span className="text-done"><Icon name="circle-check" size={14} /></span>
        <span>{`OpenCode accepted the key${who ? `: ${who}` : ''}.`}</span>
      </div>
    );
  }
  const found = !check ? null
    : check.state === 'missing' ? (/does not exist/.test(check.why ?? '') ? 'no file yet' : check.why)
      : `couldn't check it (${check.why ?? 'no reason given'}), so desk tries again`;
  return (
    <p role="status" className="flex items-center gap-2 text-[12.5px] leading-[18px] text-muted-fg tabular-nums" data-key-check="">
      <span aria-hidden="true" className="inline-block size-[7px] shrink-0 rounded-full bg-ring" />
      {`Checking for the key every 10 seconds${found ? ` · last checked ${clockSecs(check.at)}: ${found}` : ''}`}
    </p>
  );
}

// OpenCode Go: its name, then once it is written, where its key goes and what the check found.
function GoSteps({ name, setName, added, adding, refusal, check }) {
  const bad = name && !GO_NAME.test(name);
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="add-go-name" className="text-[13px] font-medium">Name</label>
        <input id="add-go-name" type="text" value={name} onChange={(e) => setName(e.target.value)} disabled={!!added || adding} autoComplete="off" spellCheck={false}
          aria-invalid={bad || undefined} aria-describedby="add-go-name-hint" className="h-9 rounded-md border border-input bg-background px-2.5 text-[13.5px] disabled:opacity-70" />
        <span id="add-go-name-hint" className={`text-[12.5px] ${bad ? 'text-fail' : 'text-muted-fg'}`}>
          {bad ? 'Use letters, digits, dots, dashes and underscores, starting with a letter or digit.' : "Shown until desk reads the account's email."}
        </span>
      </div>
      {refusal && <Refusal title={`Couldn't add ${name}`}>{refusal}</Refusal>}
      {added && (
        <>
          <ol className="m-0 flex list-none flex-col gap-2.5 p-0 text-[13.5px]">
            <Step n={1}><span>Copy an API key from <a className="font-medium underline underline-offset-3" href="https://opencode.ai/console/go" target="_blank" rel="noreferrer">opencode.ai/console/go</a>, signed in to the account you want to add.</span></Step>
            <Step n={2}>
              <span>Save it on its own in this file:</span>
              <KeyPath path={added.key_file} />
              <span className="text-[12.5px] text-muted-fg">Only desk's proxy reads it. desk never shows the key, and workers can't open the file.</span>
            </Step>
            <Step n={3}><span>Leave this open. Within a minute it shows the account's email, plan and allowance.</span></Step>
          </ol>
          <KeyState check={check} />
        </>
      )}
    </>
  );
}

// `onAdded(name)` once an OpenCode Go subscription is added; `onClose` whenever the dialog closes.
export function AddSubscription({ get, onClose, onAdded }) {
  const [kind, setKind] = useState(null);
  const [name, setName] = useState('');
  const [adding, setAdding] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const [added, setAdded] = useState(null); // { n, name, key_file }, once POST /api/subscriptions wrote it
  // Choosing Claude starts its sign-in, once: choosing another kind after leaves it be.
  const claude = useClaudeAdd(get, undefined, kind === 'claude');
  const check = useKeyCheck(get, added);
  const box = useRef(null);
  const opener = useRef(document.activeElement);
  useEffect(() => {
    box.current?.querySelector('[role="radio"]')?.focus();
    const back = opener.current;
    return () => back?.focus?.();
  }, []);

  const pick = (k) => { if (!added && !adding) setKind(k); };
  const save = async () => {
    if (!GO_NAME.test(name)) return;
    setAdding(true);
    setRefusal(null);
    const r = await postJson(get, '/api/subscriptions', { kind: 'opencode-go', name });
    setAdding(false);
    if (r.phase !== 'done') { setRefusal(r.message); return; }
    if (r.body?.n == null || !r.body?.key_file) { setRefusal("desk added it but couldn't say where its key goes. Close this and find it in the table."); return; }
    setAdded({ n: r.body.n, name, key_file: r.body.key_file });
  };
  const ready = check?.state === 'accepted';
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-overlay pt-[88px]"
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') onClose(); }}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="add-subscription-title" aria-describedby="add-subscription-sub" data-add-dialog={kind ?? ''}
        className="flex w-[640px] flex-col rounded-[10px] border border-border bg-popover text-foreground shadow-lg">
        <div className="px-5 pt-4.5 pb-1.5">
          <h2 id="add-subscription-title" className="text-base font-semibold tracking-tight">Add a subscription</h2>
          <p id="add-subscription-sub" className="mt-1 text-[13px] text-muted-fg">It starts unused for both coding and reviews.</p>
        </div>
        <div className="flex flex-col gap-3.5 px-5 py-3 text-[13.5px]">
          <div className="flex flex-col gap-1.5">
            <span id="add-kind" className="text-[13px] font-medium">Kind</span>
            <div role="radiogroup" aria-labelledby="add-kind" className="grid grid-cols-3 gap-2">
              {KINDS.map(([k, t, d]) => (
                <button key={k} type="button" role="radio" aria-checked={kind === k} disabled={(!!added || adding) && kind !== k} onClick={() => pick(k)}
                  className={`flex flex-col gap-0.5 rounded-lg border px-3 py-2.5 text-left disabled:opacity-50 ${kind === k ? 'border-foreground ring-1 ring-foreground ring-inset' : 'border-border'}`}>
                  <span className="font-semibold">{t}</span><span className="text-[12.5px] text-muted-fg">{d}</span>
                </button>
              ))}
            </div>
          </div>
          {kind === 'opencode-go' && <GoSteps name={name} setName={setName} added={added} adding={adding} refusal={refusal} check={check} />}
          {kind === 'claude' && <ClaudeAddBody c={claude} />}
          {kind === 'codex' && (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium">Run this in Terminal, open Usage (6), press a, then 2 for Codex</span>
              <Command text="desk-q" />
              <span className="text-[12.5px] text-muted-fg">desk-q makes the new Codex folder and shows the command that signs it in. It's added unused, like any other.</span>
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-border px-5 pt-3 pb-4">
          <Button variant="outline" onClick={onClose}>{kind === 'opencode-go' && !added ? 'Cancel' : 'Close'}</Button>
          {kind === 'claude' && <ClaudeAddActions c={claude} />}
          {kind === 'opencode-go' && !added && <WriteButton variant="primary" disabled={adding || !GO_NAME.test(name)} onClick={save}>{adding ? 'Adding…' : 'Continue'}</WriteButton>}
          {kind === 'opencode-go' && added && <WriteButton variant="primary" disabled={!ready} onClick={() => onAdded(added.name)}>{`Add ${added.name}`}</WriteButton>}
        </div>
      </div>
    </div>
  );
}
