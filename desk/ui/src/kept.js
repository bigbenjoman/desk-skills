import { createContext, useContext, useEffect, useRef, useState } from 'react';

// A history visit owns its filters, selection and drafts even while its screen is unmounted.
export const VisitState = createContext(null);

// State in this window (screen-spec §2.5: reloading for a new app keeps an unsent answer, the Inbox
// position and its filters). Each value is written to
// sessionStorage as the page goes away (pagehide, or saveKept() before a reload) and read back once by
// the next page. Within history, a visit also keeps its values while its screen is unmounted.
const live = new Map(); // key -> { read: () => its current value, set }
const restored = new Map(); // key -> the value the last page left, until a mount takes it
let armed = false;

// Web Storage (`name` localStorage or sessionStorage) that a refusal never throws from.
export const storage = (name) => { try { return globalThis[name] ?? null; } catch { return null; } };
export const kept = (name, key) => { try { return storage(name)?.getItem(key) ?? null; } catch { return null; } };
// A null `value` removes the key.
export const keep = (name, key, value) => {
  try { if (value == null) storage(name)?.removeItem(key); else storage(name)?.setItem(key, value); } catch { /* storage refused: only the hint is lost */ }
};
// The list saved in localStorage under `key`, or an empty one when it is missing or unreadable.
export const keptList = (key) => { try { const v = JSON.parse(kept('localStorage', key) ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
const session = () => storage('sessionStorage');
const PREFIX = 'desk:kept:';

// Writes every kept value now: Reload calls it before location.reload(), and the connection before a
// system card takes the window's place, since that unmounts the screens holding them.
export function saveKept() {
  const s = session();
  if (!s) return;
  for (const [key, { read }] of live) { try { s.setItem(PREFIX + key, JSON.stringify(read())); } catch { /* storage refused: only the restore is lost */ } }
}
// The keys of text typed for sending (the Inbox's answers); other kept values are filters and places.
export const DRAFT = 'inbox:draft:';
const visits = () => live.get('history')?.read()?.entries ?? [];
// Whether any of it is typed and not sent, on a screen now or in a visit Back returns to: a relaunch,
// which clears sessionStorage, would lose it.
export function hasUnsent() {
  const typed = ([key, value]) => key.startsWith(DRAFT) && typeof value === 'string' && value.trim() !== '';
  return [...live].map(([key, { read }]) => [key, read()]).some(typed) || visits().some((v) => Object.entries(v.values).some(typed));
}
// Drops the text typed for `question` once sent, from the field on screen and from every visit: the one
// it was sent from may have been left by then, or gone back to.
export function draftSent(question) {
  const key = DRAFT + question;
  live.get(key)?.set('');
  for (const v of visits()) delete v.values[key];
}
// Reloads the window, the kept values written first: App updated's Reload, and a terminal xterm.js
// could not load into.
export const reloadApp = () => { saveKept(); window.location.reload(); };
function arm() {
  if (armed || typeof window === 'undefined') return;
  armed = true;
  window.addEventListener('pagehide', saveKept);
}
// Everything saved, moved out of storage at a read, so a value survives one reload only: one no screen
// mounted for (an item gone from the list) is not written again, and the reload after drops it.
function drain() {
  const s = session();
  try {
    const keys = [];
    for (let i = 0; i < (s?.length ?? 0); i++) { const k = s.key(i); if (k?.startsWith(PREFIX)) keys.push(k); }
    for (const k of keys) {
      const raw = s.getItem(k);
      s.removeItem(k);
      try { restored.set(k.slice(PREFIX.length), JSON.parse(raw)); } catch { /* unreadable: starts fresh */ }
    }
  } catch { /* storage refused: nothing is restored */ }
}
// What the last page left under `key`; React may call an initialiser twice.
function take(key) {
  drain();
  return restored.get(key);
}

// useState, kept across a reload under `key`.
export function useKept(key, initial) {
  const visit = useContext(VisitState);
  const [value, setValue] = useState(() => { const v = visit && Object.hasOwn(visit, key) ? visit[key] : take(key); return v === undefined ? initial : v; });
  if (visit) visit[key] = value;
  const now = useRef(value);
  now.current = value;
  useEffect(() => {
    arm();
    restored.delete(key); // taken: a later mount in this page starts from `initial`
    const mine = { read: () => now.current, set: setValue };
    live.set(key, mine);
    return () => { if (live.get(key) === mine) live.delete(key); };
  }, [key]);
  return [value, setValue];
}
