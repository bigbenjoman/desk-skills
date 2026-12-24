import { useEffect, useLayoutEffect, useRef } from 'react';
import { saveKept, useKept, VisitState } from './kept.js';
import { client, restorePlaces, restoreSavedKeys, savedPlaces, SNAPSHOT_KEY } from './resources.js';

const visit = (path) => ({ path, values: {}, places: {} });
const captures = new WeakMap();
export const startHistory = (path = '/') => ({ entries: [visit(path)], index: 0 });
export function navigate(history, to, { replace = false } = {}) {
  const index = typeof to === 'number' ? history.index + to : history.index + 1;
  if (typeof to === 'number') return index < 0 || index >= history.entries.length ? history : { ...history, index };
  if (to === history.entries[history.index].path) return history;
  if (replace) return { ...history, entries: history.entries.map((entry, i) => i === history.index ? { ...entry, path: to } : entry) };
  return { entries: [...history.entries.slice(0, index), visit(to)], index };
}

// Only five visits own copies of their data. The resource cache (and its saved copy) supplies older
// visits; history itself saves only the small state needed to put a screen back where it was left.
export class WarmVisits {
  held = new Map();
  keep(entry, reads) {
    this.held.delete(entry);
    this.held.set(entry, reads);
    if (this.held.size > 5) this.held.delete(this.held.keys().next().value);
  }
  restore(entry, c = client, store) {
    const reads = this.held.get(entry);
    if (reads) {
      this.keep(entry, reads);
      for (const { key, data, at } of reads) c.setQueryData(key, data, { updatedAt: at });
      return undefined;
    }
    return restoreSavedKeys(entry.resources ?? [], { c, store })
      .then((recovered) => { if (recovered.length) this.keep(entry, recovered); })
      .catch(() => {});
  }
}

// `through`, where given, is a ref to the function Cmd-[ and Cmd-] move by (the app's `open`, which
// refuses a page not loaded while the server is down); `peek(n)` is the path `n` steps away, or null.
export function useHistory(initial, through) {
  const [history, setHistory] = useKept('history', startHistory(initial));
  const current = useRef(history);
  const mounted = useRef(false);
  if (!mounted.current) { restorePlaces(history.entries[history.index].places); mounted.current = true; }
  current.current = history;
  const warm = useRef(new WarmVisits());
  // Ordinary navigation can keep a pane visible while the next path reads; traversing history mounts
  // that visit's state afresh instead.
  const restoreKey = useRef(0);
  const move = (to, options) => {
    const before = current.current;
    const after = navigate(before, to, options);
    if (before === after) return;
    const entry = before.entries[before.index];
    captures.get(entry)?.();
    entry.places = savedPlaces();
    const reads = client.getQueryCache().getAll()
      .filter((q) => q.getObserversCount() && q.state.data && q.queryKey[0] !== SNAPSHOT_KEY)
      .map((q) => ({ key: q.queryKey, data: q.state.data, at: q.state.dataUpdatedAt }));
    entry.resources = reads.map(({ key }) => key);
    warm.current.keep(entry, reads);
    const next = after.entries[after.index];
    warm.current.restore(next);
    restorePlaces(next.places);
    // Forward visits abandoned by a new navigation release their data too.
    for (const key of warm.current.held.keys()) if (!after.entries.includes(key)) warm.current.held.delete(key);
    current.current = after;
    if (typeof to === 'number') restoreKey.current++;
    setHistory(after);
  };
  useEffect(() => {
    const key = (e) => {
      if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || (e.key !== '[' && e.key !== ']')) return;
      e.preventDefault();
      (through?.current ?? move)(e.key === '[' ? -1 : 1);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  const entry = history.entries[history.index];
  useLayoutEffect(() => {
    const save = () => { const e = current.current.entries[current.current.index]; e.places = savedPlaces(); saveKept(); };
    window.addEventListener('pagehide', save);
    return () => window.removeEventListener('pagehide', save);
  }, []);
  const peek = (n) => current.current.entries[current.current.index + n]?.path ?? null;
  return { entry, go: move, peek, restoreKey: restoreKey.current };
}

// Focuses the focusable element in `root` whose `attr` is `value`, without scrolling to it.
export function focusMatch(root, attr, value) {
  [...(root?.querySelectorAll(`[${attr}]`) ?? [])].find((el) => el.getAttribute(attr) === value && el.tabIndex >= 0)?.focus({ preventScroll: true });
}

// The attributes a screen names its rows, tiles and cards by.
const ROWS = ['data-row', 'data-item', 'data-card', 'data-repo', 'data-worker', 'data-conversation', 'data-top', 'data-lever', 'data-group', 'data-fold'];
// A fold with an id is a row too, by that id.
const ROW = [...ROWS.map((attr) => `[${attr}]:not([${attr}=""])`), 'details[id]'].join(', ');
const rowsNamed = (box, attr, value) => [...box.querySelectorAll(`[${attr}]`)].filter((el) => el.getAttribute(attr) === value);
const controls = (row) => [row, ...row.querySelectorAll('*')].filter((el) => el.tabIndex >= 0);
// A control whose words can change (a live figure, Show or Hide) is named by data-place, or by the kind a Changes filter picks.
const PLACES = ['data-place', 'data-pick-kind'];
const nameOf = (el) => {
  const attr = PLACES.find((a) => el.hasAttribute(a));
  return attr ? `${attr} ${el.getAttribute(attr)}` : `${el.tagName} ${el.getAttribute('aria-label') ?? el.textContent}`;
};
const called = (box, name) => controls(box).filter((el) => nameOf(el) === name);

// Where focus is in `box`: a focusable row or element by its own name, else a control by the row it is in,
// which of the rows so named that is, and its place among the row's controls. A control in no row is known
// by its name or words, and which of the controls so called it is. Null when focus is not in `box`.
export function focusPlace(box) {
  const at = document.activeElement;
  if (!at || !box.contains(at)) return null;
  const own = at.closest('[data-row], [data-item], [id]');
  if (own && box.contains(own) && own.tabIndex >= 0) return ['data-row', 'data-item', 'id'].map((attr) => [attr, own.getAttribute(attr)]).find(([, value]) => value != null);
  const row = at.closest(ROW);
  if (!row || !box.contains(row)) return [null, nameOf(at), called(box, nameOf(at)).indexOf(at)];
  const attr = ROWS.find((a) => row.getAttribute(a)) ?? 'id';
  const value = row.getAttribute(attr);
  return [attr, value, rowsNamed(box, attr, value).indexOf(row), controls(row).indexOf(at)];
}

// A row's control that has gone, or is hidden until its row holds focus, leaves it to the nearest one before
// it; any drawn again in a closed fold, to the fold's summary.
function focusControl(box, attr, value, nth, place) {
  const found = attr ? rowsNamed(box, attr, value)[nth] : called(box, value)[nth];
  if (!found) return;
  const tries = attr ? controls(found).slice(0, place + 1).reverse() : [found];
  for (let fold = found.closest('details'); fold; fold = fold.parentElement.closest('details')) tries.push(fold.querySelector('summary'));
  for (const el of tries) {
    el.focus({ preventScroll: true });
    if (document.activeElement === el) return;
  }
}

// Focus put back in `box` where focusPlace found it.
export const refocus = (box, place) => (place.length > 2 ? focusControl : focusMatch)(box, ...place);

// Restore nested scrollers and focus before paint. Rows are found by identity, so a refresh that moves
// the selected row never transfers selection to whichever row took its old position.
export function HistoryScreen({ entry, children }) {
  const root = useRef(null);
  useLayoutEffect(() => {
    const box = root.current;
    const frame = box.parentElement;
    let captured = false;
    // Nested scrollers are known by what they are (tag, class and data attributes), counted only among
    // elements alike, so rows added or removed before a pane never hand its offset to another element.
    // The key 0 is the frame's own scroller.
    const scrollers = () => {
      const seen = new Map();
      const out = new Map([[0, frame]]);
      for (const el of box.querySelectorAll('*')) {
        const data = [...el.attributes].filter((a) => a.name.startsWith('data-')).map((a) => a.name).sort().join(',');
        const kind = `${el.tagName}#${el.id}.${el.getAttribute('class') ?? ''}[${data}]`;
        const n = seen.get(kind) ?? 0;
        seen.set(kind, n + 1);
        out.set(`${kind}:${n}`, el);
      }
      return out;
    };
    const save = () => {
      entry.scroll = [...scrollers()].map(([key, el]) => [key, el.scrollTop, el.scrollLeft]).filter(([key, top, left]) => key === 0 || top || left);
      entry.focus = focusPlace(box) ?? entry.focus;
    };
    const restore = () => {
      const all = scrollers();
      if (frame) { frame.scrollTop = 0; frame.scrollLeft = 0; }
      for (const [key, top, left] of entry.scroll ?? []) { const el = all.get(key); if (el) { el.scrollTop = top; el.scrollLeft = left; } }
      if (entry.focus) refocus(box, entry.focus);
    };
    restore();
    // A cold visit can draw its loading pane before IndexedDB supplies its rows. Reapply once that
    // content commits, and stop watching as soon as the user scrolls, clicks or types, so a later
    // refresh never puts back a position or focus they have since moved from.
    const observer = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => { stop(); restore(); });
    const acts = ['wheel', 'pointerdown', 'keydown', 'touchstart'];
    const stop = () => { observer?.disconnect(); for (const a of acts) frame?.removeEventListener(a, stop, true); };
    if (observer && (entry.scroll?.length || entry.focus)) {
      observer.observe(box, { childList: true, subtree: true });
      for (const a of acts) frame?.addEventListener(a, stop, true);
    }
    const hide = () => { save(); saveKept(); };
    captures.set(entry, () => { save(); captured = true; });
    window.addEventListener('pagehide', hide);
    // Capture while the old DOM still exists, including when the frame changes to a system card.
    return () => { stop(); if (!captured) save(); captures.delete(entry); window.removeEventListener('pagehide', hide); };
  }, [entry]);
  return <VisitState.Provider value={entry.values}><div ref={root} className="contents">{children}</div></VisitState.Provider>;
}
