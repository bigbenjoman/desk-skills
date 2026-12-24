import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App.jsx';

// The Mac's appearance as Electron passes it to the page, switchable while the app is open.
function appearance(dark) {
  const listeners = new Set();
  const query = { matches: dark, addEventListener: (_, f) => listeners.add(f), removeEventListener: (_, f) => listeners.delete(f) };
  window.matchMedia = vi.fn(() => query);
  return { set(next) { query.matches = next; act(() => listeners.forEach((f) => f())); }, listeners };
}

afterEach(() => { cleanup(); delete document.documentElement.dataset.theme; vi.unstubAllGlobals(); });

describe('the theme follows the Mac', () => {
  it('uses the dark tokens in dark appearance, and the light ones in light', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const mac = appearance(true);
    render(<App />);
    expect(document.documentElement.dataset.theme).toBe('dark');
    mac.set(false);
    expect(document.documentElement.dataset.theme).toBe('light');
    mac.set(true);
    expect(document.documentElement.dataset.theme).toBe('dark');
    cleanup();
    expect(mac.listeners.size).toBe(0);
  });

  it('shows when the snapshot it has was read', async () => {
    appearance(false);
    const at = new Date(2026, 10, 22, 10, 7).toISOString();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ at, rev: 1 }), { status: 200 })));
    vi.stubGlobal('caches', undefined);
    render(<App />);
    expect(await screen.findByText('As of 10:07')).toBeTruthy();
  });
});

// The custom properties a block declares, as { name: value }.
const tokens = (block) => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
const blocks = (css) => ({
  light: tokens(css.match(/:root\{([\s\S]*?)\n\}/)[1]),
  system: tokens(css.match(/@media \(prefers-color-scheme: dark\)\{:root:not\(\[data-theme="light"\]\)\{([\s\S]*?)\n\}\}/)[1]),
  dark: tokens(css.match(/:root\[data-theme="dark"\]\{([\s\S]*?)\n\}/)[1]),
});
// The canvas draws macOS windows on a board; these are its board and window chrome, not the app's.
const chrome = (name) => /^(cv-|tl-|win-edge$)/.test(name);
const appTokens = (t) => Object.fromEntries(Object.entries(t).filter(([k]) => !chrome(k)));

// The approved Dispatch boards' own colours (approved v3 review.css, the lemon palette), by the names it gives
// them; `muted` is desk's addition, a neutral between the boards' panel and line that they have no name for.
// `pick` and `bar` are the Models catalogue boards' (catalogue-v4).
const BOARD = {
  light: { bg: '#ffffff', panel: '#fcfbf5', ink: '#220a0f', sub: '#655956', line: '#ded9ca', tint: '#fffdd3', accent: '#220a0f',
    warn: '#75490f', amber: '#fff1cd', good: '#125a22', goodBg: '#e6f6e7', sand: '#c0b591', muted: '#f5f2e8', pick: '#fffdd3', bar: '#a4742c' },
  dark: { bg: '#220a0f', panel: '#30171d', ink: '#fffdd3', sub: '#c0b591', line: '#583d40', tint: '#41242b', accent: '#ffe500',
    warn: '#ffe38d', amber: '#4b3015', good: '#a1edab', goodBg: '#163a20', sand: '#c0b591', muted: '#41242b', pick: '#463019', bar: '#ffe500' },
};
const approved = (b, dark) => ({ background: b.bg, foreground: b.ink, card: b.bg, popover: dark ? b.panel : b.bg, muted: b.muted, 'muted-fg': b.sub,
  subtle: b.panel, faint: dark ? b.panel : b.muted, border: b.line, input: b.line, ring: b.sand, focus: b.accent, primary: '#ffe500', 'primary-fg': '#220a0f',
  secondary: b.muted, 'secondary-fg': b.ink, sidebar: b.panel, 'sidebar-accent': b.tint, needs: b.warn, 'needs-bg': b.amber, done: b.good, 'done-bg': b.goodBg, pick: b.pick, bar: b.bar });

describe("the theme is the canvas's, in the approved palette", () => {
  // A path, not a URL object: under jsdom the global URL is jsdom's, which node:fs does not take.
  const here = dirname(fileURLToPath(import.meta.url));
  const canvas = blocks(readFileSync(join(here, '../../../docs/design/DS-691/project/index.html'), 'utf8'));
  const app = blocks(readFileSync(join(here, 'theme.css'), 'utf8'));

  it('has every light token, value for value', () => {
    const { 'font-sans': sans, ...rest } = appTokens(canvas.light);
    expect(app.light).toMatchObject({ ...rest, ...approved(BOARD.light, false) });
    // The fontsource package names Geist "Geist Sans"; it sits second, after the canvas's "Geist".
    expect(app.light['font-sans']).toBe(sans.replace('"Geist",', '"Geist","Geist Sans",'));
  });

  it('has every dark token, value for value, for the system appearance and for data-theme="dark"', () => {
    expect(app.system).toEqual({ ...appTokens(canvas.system), ...approved(BOARD.dark, true) });
    expect(app.dark).toEqual({ ...appTokens(canvas.dark), ...approved(BOARD.dark, true) });
  });
});
