// What Settings' sections share: a section's failed read, a group's heading, and the word beside a control
// that says whether its change was saved.
import { useEffect, useRef, useState } from 'react';
import { Unanswered } from './loading.jsx';
import { readAgain } from './resources.js';

const SAVED_MS = 2000;
const COULD_NOT = "Desk's server didn't answer.";
// A section whose read went unanswered with nothing kept: a dash and the inline error line, with Try again.
export const Unread = ({ url }) => <Unanswered error={COULD_NOT} retry={() => readAgain(url)} />;
export const GROUP_TITLE = 'text-[17px] leading-6 font-semibold tracking-tight';

// What the last change came to: { id, ok, why }, the control's id with `Saved` for 2 s once the file has it, or
// `Not saved` until the next change where it was refused, with desk's reason where the promise gave { why }.
// -> [result, save(id, ok-promise), clear()]
export function useSaved() {
  const [saved, setSaved] = useState(null);
  const timer = useRef(null);
  const last = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const save = async (id, pending) => {
    clearTimeout(timer.current);
    setSaved(null);
    const n = ++last.current;
    const r = await pending;
    const ok = !!r && !r.why;
    if (n !== last.current) return; // a later change says its own
    setSaved({ id, ok, why: r?.why ?? null });
    if (ok) timer.current = setTimeout(() => setSaved(null), SAVED_MS);
  };
  const clear = () => { clearTimeout(timer.current); last.current += 1; setSaved(null); };
  return [saved, save, clear];
}
// `where` is said to a screen reader after Saved, for a control inside its row.
export function Saved({ of, id, where = '', className = 'ml-auto shrink-0' }) {
  if (of?.id !== id) return null;
  return of.ok ? <span role="status" className={`${className} flex items-center gap-1 text-[12.5px] text-done`}><span aria-hidden="true">✓</span>Saved{where && <span className="sr-only">{where}</span>}</span>
    : <span role="alert" className={`${className} flex items-center gap-1 text-[12.5px] text-fail`}><span aria-hidden="true">✕</span>Not saved. Try again.</span>;
}
