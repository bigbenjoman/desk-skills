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

export function useHistory(initial) {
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
      move(e.key === '[' ? -1 : 1);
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
  return { entry, go: move, index: history.index, restoreKey: restoreKey.current };
}

// Restore nested scrollers and focus before paint. Rows are found by identity, so a refresh that moves
// the selected row never transfers selection to whichever row took its old position.
export function HistoryScreen({ entry, children }) {
  const root = useRef(null);
  useLayoutEffect(() => {
    const box = root.current;
    let captured = false;
    const nodes = () => [box.parentElement, ...box.querySelectorAll('*')];
    const save = () => {
      entry.scroll = nodes().map((el, i) => [i, el.scrollTop, el.scrollLeft]).filter(([i, top, left]) => i === 0 || top || left);
      const el = document.activeElement?.closest?.('[data-row], [data-item], [id]');
      if (el && box.contains(el)) entry.focus = ['data-row', 'data-item', 'id'].map((attr) => [attr, el.getAttribute(attr)]).find(([, value]) => value != null);
    };
    const restore = () => {
      const all = nodes();
      if (all[0]) { all[0].scrollTop = 0; all[0].scrollLeft = 0; }
      for (const [i, top, left] of entry.scroll ?? []) if (all[i]) { all[i].scrollTop = top; all[i].scrollLeft = left; }
      if (entry.focus) {
        const [attr, value] = entry.focus;
        [...box.querySelectorAll(`[${attr}]`)].find((el) => el.getAttribute(attr) === value)?.focus({ preventScroll: true });
      }
    };
    restore();
    // A cold visit can draw its loading pane before IndexedDB supplies its rows. Reapply once that
    // content commits, but stop watching before the user can scroll or a refresh rearranges the rows.
    const observer = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => { observer.disconnect(); restore(); });
    if (observer && (entry.scroll?.length || entry.focus)) observer.observe(box, { childList: true, subtree: true });
    const hide = () => { save(); saveKept(); };
    captures.set(entry, () => { save(); captured = true; });
    window.addEventListener('pagehide', hide);
    // Capture while the old DOM still exists, including when the frame changes to a system card.
    return () => { observer?.disconnect(); if (!captured) save(); captures.delete(entry); window.removeEventListener('pagehide', hide); };
  }, [entry]);
  return <VisitState.Provider value={entry.values}><div ref={root} className="contents">{children}</div></VisitState.Provider>;
}
