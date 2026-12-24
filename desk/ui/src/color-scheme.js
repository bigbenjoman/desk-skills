import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

const DARK = '(prefers-color-scheme: dark)';

// The app's own display preferences (screen-spec §9.2): Theme, Density, Open at login, Show dock badge,
// Default place for conversations and Notifications. Desk.app keeps them in its preferences file outside desk's state
// (window.desk.prefs / setPref); no desk command runs. A window
// without that bridge (an older Desk.app) shows a choice at once but saves nothing, so setPref answers
// false. Anything missing or unreadable is the default, with no error. The choices are declared here:
// the shell's file keeps whatever the window sends for a known key.
// Open at login and Show dock badge are Desk.app's to act on (desk/shell/app.mjs): it reads the same file.
export const THEMES = ['system', 'light', 'dark'];
export const DENSITIES = ['comfortable', 'compact'];
export const SWITCH = ['on', 'off'];
// Default place for conversations: where the Start sheet's Open in starts.
export const PLACES = ['desk', 'terminal', 'iterm'];
// Settings · Notifications, which the supervisor reads from the same file: the kinds turned off, quiet
// hours (null for none), the repos muted and who sends them. The supervisor's reading of it is
// desk/bin/notify-sender.mjs normalizeNotify, which this must match rule for rule: the window is built
// from a copy of desk/ui alone, so it cannot import it (tests/test_desk_ui_settings.mjs holds the two to
// the same answers).
export const NOTIFY_KINDS = ['production', 'digest', 'health', 'refused', 'driver', 'needs'];
export const DEFAULT_NOTIFY = { off: ['needs'], quiet: null, muted: [], sender: 'desk' };
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const SLUG = /^[A-Za-z0-9._-]+__[A-Za-z0-9._-]+$/;
export function validNotify(n) {
  const r = n && typeof n === 'object' && !Array.isArray(n) ? n : {};
  const q = r.quiet;
  return {
    off: Array.isArray(r.off) ? [...new Set(r.off.filter((k) => NOTIFY_KINDS.includes(k) && k !== 'production'))] : DEFAULT_NOTIFY.off,
    quiet: q && HHMM.test(q.from) && HHMM.test(q.to) && q.from !== q.to ? { from: q.from, to: q.to } : null,
    muted: Array.isArray(r.muted) ? [...new Set(r.muted.filter((s) => typeof s === 'string' && SLUG.test(s)))].slice(0, 200) : [],
    sender: r.sender === 'supervisor' ? 'supervisor' : 'desk',
  };
}
export const DEFAULT_PREFS = { theme: 'system', density: 'comfortable', openAtLogin: 'off', dockBadge: 'on', conversations: 'desk', notifications: DEFAULT_NOTIFY };
const CHOICES = { theme: THEMES, density: DENSITIES, openAtLogin: SWITCH, dockBadge: SWITCH, conversations: PLACES };
const valid = (p) => ({
  ...Object.fromEntries(Object.entries(CHOICES).map(([k, opts]) => [k, opts.includes(p?.[k]) ? p[k] : DEFAULT_PREFS[k]])),
  notifications: validNotify(p?.notifications),
});
const allowed = (key, value) => (key === 'notifications' ? !!value && typeof value === 'object' && !Array.isArray(value) : !!CHOICES[key]?.includes(value));

// `bridge` is window.desk (the tests pass a stub). -> { prefs, setPref(key, value) -> Promise<boolean> }
export function usePrefs(bridge = globalThis.window?.desk) {
  const [prefs, setPrefs] = useState(() => ({ ...DEFAULT_PREFS }));
  // The preferences as the file last held them, which a refused change goes back to.
  const filed = useRef(prefs);
  useEffect(() => {
    if (!bridge?.prefs) return undefined;
    let live = true;
    Promise.resolve().then(() => bridge.prefs()).then((p) => { if (live) { filed.current = valid(p); setPrefs(filed.current); } }, () => {});
    return () => { live = false; };
  }, [bridge]);
  const setPref = useCallback(async (key, value) => {
    if (!allowed(key, value)) return false;
    if (key === 'notifications') value = validNotify(value);
    let saved = null;
    // Shown at once; the file follows.
    setPrefs((p) => ({ ...p, [key]: value }));
    try { saved = bridge?.setPref ? await bridge.setPref(key, value) : null; } catch { saved = null; }
    if (saved && typeof saved === 'object') { filed.current = valid(saved); setPrefs(filed.current); }
    // Refused: back to what the file holds, unless a later choice has replaced this one.
    else if (!saved && bridge?.setPref) setPrefs((p) => (p[key] === value ? { ...p, [key]: filed.current[key] } : p));
    return !!saved;
  }, [bridge]);
  return { prefs, setPref };
}

export const Prefs = createContext({ prefs: DEFAULT_PREFS, setPref: async () => false });
export const usePrefsContext = () => useContext(Prefs);

// Keeps <html data-theme> on the chosen theme: with System, the Mac's appearance, which Electron passes
// to the page as prefers-color-scheme, followed when it changes while the window is open. <html
// data-density> carries the density.
export function useColorScheme(root = document.documentElement, { theme = 'system', density = 'comfortable' } = {}) {
  useEffect(() => {
    const query = window.matchMedia(DARK);
    const apply = () => { root.dataset.theme = theme === 'system' ? (query.matches ? 'dark' : 'light') : theme; };
    apply();
    if (theme !== 'system') return undefined;
    query.addEventListener('change', apply);
    return () => query.removeEventListener('change', apply);
  }, [root, theme]);
  useEffect(() => { root.dataset.density = density; }, [root, density]);
}
