// What Settings' sections share: a section's failed read, a group's heading, a choice of one, and the word
// beside a control that says whether its change was saved.
import { useEffect, useRef, useState } from 'react';
import { Unanswered } from './loading.jsx';
import { readAgain } from './resources.js';
import { capital } from './words.js';

const SAVED_MS = 2000;
const COULD_NOT = "Desk's server didn't answer.";
// A section whose read went unanswered with nothing kept: a dash and the inline error line, with Try again.
export const Unread = ({ url }) => <Unanswered error={COULD_NOT} retry={() => readAgain(url)} />;
export const GROUP_TITLE = 'text-[17px] leading-6 font-semibold tracking-tight';

// A choice of one, named by `label` or by the element `labelledby`; `names` holds an option's words where they
// are not the option itself. `locked` shows it but takes no choice, `title` saying why.
export function Radios({ label, labelledby, options, names = {}, value, onPick, locked = false, title }) {
  return (
    <div role="radiogroup" aria-label={label} aria-labelledby={labelledby} className="inline-flex rounded-md border border-border bg-muted p-0.5">
      {options.map((o) => (
        <button key={o} type="button" role="radio" aria-checked={o === value} aria-disabled={locked || undefined} title={title} onClick={locked ? undefined : () => onPick(o)}
          className={`h-7 rounded-[5px] px-3 text-[13px] ${o === value ? 'bg-background font-medium shadow-sm' : 'text-muted-fg hover:text-foreground'} ${locked ? 'cursor-not-allowed opacity-60' : ''}`}>{names[o] ?? capital(o)}</button>
      ))}
    </div>
  );
}

// What each control's last change came to, by the control's id: { id, ok, why, want }, with `Saved` for 2 s once
// the file has it, or `Not saved` until that control's next change where it was refused, with desk's reason and
// the value asked for where the promise gave { why, want }.
// -> [results, save(id, ok-promise), clear(test)]: clear drops the results shown whose id passes, never one still
// awaited
export function useSaved() {
  const [saved, setSaved] = useState({});
  const last = useRef(new Map()); // id -> its latest change: { timer }
  useEffect(() => () => { for (const c of last.current.values()) clearTimeout(c.timer); }, []);
  const clear = (test) => setSaved((was) => Object.fromEntries(Object.entries(was).filter(([id]) => !test(id))));
  const save = async (id, pending) => {
    const change = { timer: null };
    clearTimeout(last.current.get(id)?.timer);
    last.current.set(id, change);
    clear((x) => x === id);
    const r = await pending;
    if (last.current.get(id) !== change) return; // a later change of this control says its own
    const ok = !!r && !r.why;
    setSaved((was) => ({ ...was, [id]: { id, ok, why: r?.why ?? null, want: r?.want ?? null } }));
    if (ok) change.timer = setTimeout(() => clear((x) => x === id), SAVED_MS);
  };
  return [saved, save, clear];
}
// `where` is said to a screen reader after Saved, for a control inside its row.
export function Saved({ of, id, where = '', className = 'ml-auto shrink-0' }) {
  const r = of[id];
  if (!r) return null;
  return r.ok ? <span role="status" className={`${className} flex items-center gap-1 text-[12.5px] text-done`}><span aria-hidden="true">✓</span>Saved{where && <span className="sr-only">{where}</span>}</span>
    : <span role="alert" className={`${className} flex items-center gap-1 text-[12.5px] text-fail`}><span aria-hidden="true">✕</span>Not saved. Try again.</span>;
}
