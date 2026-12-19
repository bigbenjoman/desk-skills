// Usage & costs' Add subscription dialog (board E6): its kind, then how it is added. An OpenCode Go
// subscription is named, written unused (POST /api/subscriptions, which answers its number and key file,
// or refuses the name in desk's words), and its key file checked every 10 s (GET /api/subscriptions/<n>)
// until OpenCode accepts the key, when Add <name> enables. A Vercel Token Pass one is named, told where its
// key goes (POST /api/subscriptions/key-file), and added once its key is saved (POST /api/subscriptions),
// which desk does only once Vercel takes the key: a refusal says why and adds nothing. A Claude one is
// signed in from Terminal (useClaudeAdd); so is a Codex one, once it is named, as its folder holds the name
// as its label.
import { useEffect, useRef, useState } from 'react';
import { Icon } from './icons.jsx';
import { ClaudeAddActions, ClaudeAddBody, postJson, Refusal, useClaudeAdd } from './subscription-writes.jsx';
import { Button, useCopy, WriteButton } from './system.jsx';

const KEY_CHECK_MS = 10_000;
const TOKEN_PASS = 'vercel-token-pass';
const KINDS = [['claude', 'Claude', 'Sign in from a terminal'], ['codex', 'Codex', 'Sign in from a terminal'], ['opencode-go', 'OpenCode Go', 'Save an API key'],
  [TOKEN_PASS, 'Vercel Token Pass', 'Save an API key']];
// The team's Token Pass page on Vercel, which asks for the team.
const TOKEN_PASS_PAGE = 'https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Ftoken-pass&title=Go+to+Token+Pass';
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

function Step({ n, children }) {
  return (
    <li className="grid grid-cols-[22px_1fr] items-start gap-2.5 leading-5">
      <span className="size-[22px] rounded-full bg-muted text-center text-xs leading-[22px] font-semibold">{n}</span>
      <div className="flex min-w-0 flex-col gap-1.5">{children}</div>
    </li>
  );
}

// A line to copy, a path or a command, with its Copy button.
function CopyLine({ text, label, ...data }) {
  const [copied, copy] = useCopy();
  return (
    <div className="flex items-center gap-2 rounded-md border border-border bg-muted py-1.5 pr-1.5 pl-2.5" {...data}>
      <code className="flex-1 font-mono text-[12.5px] break-all select-all">{text}</code>
      <Button variant="outline" onClick={() => copy(text)}>{copied ? 'Copied' : label}</Button>
    </div>
  );
}
const KeyPath = ({ path }) => <CopyLine text={path} label="Copy path" data-key-file="" />;
const KEY_FILE_HINT = "Only desk's proxy reads it. desk never shows the key, and workers can't open the file.";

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

// The name a Go or Codex subscription is added under.
function NameField({ id, name, setName, disabled }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium">Name</label>
      <input id={id} type="text" value={name} onChange={(e) => setName(e.target.value)} disabled={disabled} autoComplete="off" spellCheck={false}
        aria-describedby={`${id}-hint`} className="h-9 rounded-md border border-input bg-background px-2.5 text-[13.5px] disabled:opacity-70" />
      <span id={`${id}-hint`} className="text-[12.5px] text-muted-fg">Shown until desk reads the account's email.</span>
    </div>
  );
}

// OpenCode Go: its name, then once it is written, where its key goes and what the check found.
function GoSteps({ name, setName, added, adding, refusal, check }) {
  return (
    <>
      <NameField id="add-go-name" name={name} setName={setName} disabled={!!added || adding} />
      {refusal && <Refusal title={`Couldn't add ${name}`}>{refusal}</Refusal>}
      {added && (
        <>
          <ol className="m-0 flex list-none flex-col gap-2.5 p-0 text-[13.5px]">
            <Step n={1}><span>Copy an API key from <a className="font-medium underline underline-offset-3" href="https://opencode.ai/console/go" target="_blank" rel="noreferrer">opencode.ai/console/go</a>, signed in to the account you want to add.</span></Step>
            <Step n={2}>
              <span>Save it on its own in this file:</span>
              <KeyPath path={added.key_file} />
              <span className="text-[12.5px] text-muted-fg">{KEY_FILE_HINT}</span>
            </Step>
            <Step n={3}><span>Leave this open. Within a minute it shows the account's email, plan and allowance.</span></Step>
          </ol>
          <KeyState check={check} />
        </>
      )}
    </>
  );
}

// Vercel Token Pass: its name, then once desk has said where its key goes and the command that makes it
// (`keyFile`, { key_file, key_command }), how to make the key and save it. Add <name> has desk check the
// key with Vercel; `refusal` is why it was not added.
function TokenPassSteps({ name, setName, keyFile, busy, refusal }) {
  return (
    <>
      <NameField id="add-tp-name" name={name} setName={setName} disabled={!!keyFile || busy} />
      {refusal && <Refusal title={`Couldn't add ${name}`}>{refusal}</Refusal>}
      {keyFile && (
        <ol className="m-0 flex list-none flex-col gap-2.5 p-0 text-[13.5px]">
          <Step n={1}>
            <span>Create a key scoped to Token Pass, signed in to the team whose <a className="font-medium underline underline-offset-3" href={TOKEN_PASS_PAGE} target="_blank" rel="noreferrer">Token Pass</a> you want to add:</span>
            <CopyLine text={keyFile.key_command} label="Copy command" data-key-command="" />
          </Step>
          <Step n={2}>
            <span>Save it on its own in this file:</span>
            <KeyPath path={keyFile.key_file} />
            <span className="text-[12.5px] text-muted-fg">{KEY_FILE_HINT}</span>
          </Step>
          <Step n={3}><span>{`Then choose Add ${name}. desk checks the key with Vercel and adds it only if Vercel takes it as a Token Pass key.`}</span></Step>
        </ol>
      )}
    </>
  );
}

// `onAdded(name)` once an OpenCode Go or Token Pass subscription is added; `onClose` whenever the dialog
// closes.
export function AddSubscription({ get, onClose, onAdded }) {
  const [kind, setKind] = useState(null);
  const [name, setName] = useState('');
  const [adding, setAdding] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const [added, setAdded] = useState(null); // { n, name, key_file }, once POST /api/subscriptions wrote it
  // Choosing Claude starts its sign-in, once: choosing another kind after leaves it be.
  const claude = useClaudeAdd(get, undefined, kind === 'claude');
  // Codex is named first: Continue starts its sign-in, and the kind stays chosen from then.
  const [codexName, setCodexName] = useState(null);
  const codex = useClaudeAdd(get, undefined, kind === 'codex' && !!codexName, { tool: 'codex', name: codexName });
  const check = useKeyCheck(get, added);
  // Token Pass: where its key goes and the command that makes it, once desk has said, and whether desk is
  // checking its key now.
  const [tpFile, setTpFile] = useState(null);
  const [tpBusy, setTpBusy] = useState(false);
  const box = useRef(null);
  const opener = useRef(document.activeElement);
  useEffect(() => {
    box.current?.querySelector('[role="radio"]')?.focus();
    const back = opener.current;
    return () => back?.focus?.();
  }, []);

  const locked = !!added || adding || !!codexName || !!tpFile || tpBusy;
  const pick = (k) => { if (!locked) { setKind(k); setRefusal(null); } };
  // Token Pass's Continue: where its key goes, or why the name is refused.
  const tpName = async () => {
    if (!name) return;
    setTpBusy(true);
    setRefusal(null);
    const r = await postJson(get, '/api/subscriptions/key-file', { kind: TOKEN_PASS, name });
    setTpBusy(false);
    if (!r.body?.key_file || !r.body?.key_command) { setRefusal(r.message ?? "desk couldn't say where its key goes."); return; }
    setTpFile({ key_file: r.body.key_file, key_command: r.body.key_command });
  };
  // Token Pass's Add <name>: desk-env adds it once Vercel takes its key, else says why and adds nothing.
  const tpAdd = async () => {
    setTpBusy(true);
    setRefusal(null);
    const r = await postJson(get, '/api/subscriptions', { kind: TOKEN_PASS, name });
    setTpBusy(false);
    if (r.phase !== 'done') { setRefusal(r.message); return; }
    onAdded(name);
  };
  const save = async () => {
    if (!name) return;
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
            <div role="radiogroup" aria-labelledby="add-kind" className="grid grid-cols-4 gap-2">
              {KINDS.map(([k, t, d]) => (
                <button key={k} type="button" role="radio" aria-checked={kind === k} disabled={locked && kind !== k} onClick={() => pick(k)}
                  className={`flex flex-col gap-0.5 rounded-lg border px-3 py-2.5 text-left disabled:opacity-50 ${kind === k ? 'border-foreground ring-1 ring-foreground ring-inset' : 'border-border'}`}>
                  <span className="font-semibold">{t}</span><span className="text-[12.5px] text-muted-fg">{d}</span>
                </button>
              ))}
            </div>
          </div>
          {kind === 'opencode-go' && <GoSteps name={name} setName={setName} added={added} adding={adding} refusal={refusal} check={check} />}
          {kind === TOKEN_PASS && <TokenPassSteps name={name} setName={setName} keyFile={tpFile} busy={tpBusy} refusal={refusal} />}
          {kind === 'claude' && <ClaudeAddBody c={claude} />}
          {kind === 'codex' && <NameField id="add-codex-name" name={name} setName={setName} disabled={!!codexName} />}
          {kind === 'codex' && codexName && <ClaudeAddBody c={codex} />}
        </div>
        <div className="flex justify-end gap-2 border-t border-border px-5 pt-3 pb-4">
          <Button variant="outline" onClick={onClose}>{(kind === 'opencode-go' && !added) || (kind === 'codex' && !codexName) || kind === TOKEN_PASS ? 'Cancel' : 'Close'}</Button>
          {kind === 'claude' && <ClaudeAddActions c={claude} />}
          {kind === 'codex' && !codexName && <WriteButton variant="primary" disabled={!name} onClick={() => setCodexName(name)}>Continue</WriteButton>}
          {kind === 'codex' && codexName && codex.state.why === 'open' && <Button variant="outline" onClick={() => setCodexName(null)}>Change name</Button>}
          {kind === 'codex' && codexName && <ClaudeAddActions c={codex} />}
          {kind === 'opencode-go' && !added && <WriteButton variant="primary" disabled={adding || !name} onClick={save}>{adding ? 'Adding…' : 'Continue'}</WriteButton>}
          {kind === 'opencode-go' && added && <WriteButton variant="primary" disabled={!ready} onClick={() => onAdded(added.name)}>{`Add ${added.name}`}</WriteButton>}
          {kind === TOKEN_PASS && !tpFile && <WriteButton variant="primary" disabled={tpBusy || !name} onClick={tpName}>Continue</WriteButton>}
          {kind === TOKEN_PASS && tpFile && <WriteButton variant="primary" disabled={tpBusy} onClick={tpAdd}>{tpBusy ? 'Checking with Vercel…' : `Add ${name}`}</WriteButton>}
        </div>
      </div>
    </div>
  );
}
