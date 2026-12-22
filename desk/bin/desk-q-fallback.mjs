// desk-q view 6's vendor fallback (DS-1724): the "When Claude is full" line under the subscriptions,
// the headline while new coding work is on OpenCode Go or Codex or every vendor is full, and the order
// editor o opens, which writes through desk-env setVendorFallback, the same validation and locked
// machine-profile write as `desk-env subscription fallback`. Board 4 of DS-1724's design. The chain
// is fallback-chain.mjs fallbackChain's. Kept out of desk-q.mjs and desk-q-model.mjs, which only shrink.
import {
  rereadChangedMachineProfile,
  setVendorFallback,
} from './desk-env.mjs';
import {
  BOLD,
  GOOD,
  GREY,
  WARN,
  cut,
  leadLines,
  pad,
  planText,
  resetText,
  segLine,
  subRuns,
  withOthers,
} from './desk-q-model.mjs';
import {
  VENDOR_LABEL,
  fallbackChain,
  newestFallbackState,
} from './fallback-chain.mjs';
import { SHORT_KIND } from './logins.mjs';
import { FALLBACK_VENDORS, vendorKind } from './machine.mjs';
import { limitWord } from './usage-limit.mjs';

// The vendor fallback as fallback-chain.mjs fallbackChain reads it (`chain`): the order desk moves new
// coding work along while the Claude coding default is at its limit, which vendor has it now, and, with
// every vendor full, which comes back first. Board 4 of DS-1724's design.
export const FB_SHORT = Object.freeze({ claude: 'Claude', ...Object.fromEntries(FALLBACK_VENDORS.map((v) => [v, SHORT_KIND[vendorKind(v)] ?? v])) });
const FB_LONG = Object.freeze({ claude: 'Claude', ...VENDOR_LABEL });
// A vendor as the chain names it: its label there, else its kind.
const fbLabel = (chain, v) => chain?.vendors?.find((x) => x.vendor === v)?.label || FB_LONG[v] || v;
const fbWhen = (iso, now) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? resetText(t, now) : null; };
// Who comes back first while every vendor in the order is full: "Codex is back first, at 14:00." The
// chain's state names it (fallback-state.mjs hold.first_back).
function firstBack(chain, now) {
  const f = chain?.state?.hold?.first_back;
  if (!f?.vendor) return 'desk starts again when the first of them has room.';
  const at = fbWhen(f.at, now);
  return `${FB_LONG[f.vendor] ?? f.vendor} is back first${at ? `, at ${at}` : ''}.`;
}
// The line under the tabs while new coding work is on Go or Codex, or while every vendor is full; null
// otherwise, when the usual headline says what codes. `def` is the coding default's row.
export function fallbackHeadline(chain, def, now, w = 104) {
  const st = chain?.state;
  // The pass's last state, as far as the setting still stands: turned off, or its vendor taken out of
  // the order since, it says nothing (the chain line says what happens now).
  if (!chain?.on || !st) return null;
  const claude = def?.tool === 'claude' ? subRuns(def) : [['Claude', BOLD]];
  const used = def?.tool === 'claude' && def.limit ? ` has used its ${limitWord(def.limit.type) ?? 'usage'} allowance.` : ' is at its usage limit.';
  if (FALLBACK_VENDORS.includes(st.active) && chain.order.includes(st.active)) {
    const back = fbWhen(st.claude_back_at, now);
    return [...leadLines('', [['▲ ', WARN], ...claude, [used, null]], w),
      ...leadLines('  ', [['New coding work is on ', null], [fbLabel(chain, st.active), BOLD], [back ? ` until ${back}.` : ' until Claude has room again.', null]], w),
      ...leadLines('  ', [['Commits, reviews and resumes wait for Claude.', null]], w)];
  }
  if (st.hold) {
    const names = ['claude', ...chain.order].map((v) => FB_LONG[v] ?? v);
    const all = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)} are all full.` : `${names[0]} is full.`;
    return [...leadLines('', [['▲ ', WARN], [all, BOLD], [' Nothing new starts.', null]], w), ...leadLines('  ', [[firstBack(chain, now), null]], w)];
  }
  return null;
}
// The chain under the subscriptions: "When Claude is full   1 Claude → 2 Go → 3 Codex → wait", the vendor
// in use bold, one passed over grey with why, then what is happening now. Off, or with nothing listed,
// it says the repos wait for Claude's reset.
const FB_LEAD = '  When Claude is full   ';
// A usable vendor no recent pass reached (`checked: false`, a Codex sign-in read from its files only):
// shown as usable, with the chain's quiet note.
const unchecked = (x) => x?.checked === false && x.usable;
export function fallbackRows(chain, now, w = 104) {
  if (!chain) return [];
  const st = chain.state ?? {};
  const ind = ' '.repeat(FB_LEAD.length);
  const press = [['  Press ', GREY], ['o', BOLD], [' to change it.', GREY]];
  if (!chain.on || !chain.order.length) {
    const why = !chain.on ? 'off: its repos wait for Claude\'s reset.' : 'no vendor is listed, so its repos wait for Claude\'s reset.';
    return [segLine([[FB_LEAD, BOLD], [why, null], ...press])];
  }
  const vendors = chain.order.map((v) => chain.vendors?.find((x) => x.vendor === v) ?? { vendor: v, usable: true, why: null });
  const steps = [['1 Claude', st.active == null && !st.hold ? null : GREY],
    ...vendors.flatMap((x, i) => [[' → ', GREY], [`${i + 2} ${FB_SHORT[x.vendor] ?? x.vendor}`, st.active === x.vendor ? BOLD : x.usable ? null : GREY]]),
    [' → wait', GREY]];
  const lines = [segLine([[FB_LEAD, BOLD], ...steps, ...press])];
  const since = st.since ? fbWhen(st.since, now) : null;
  if (st.active) lines.push(segLine([[ind, null], [`${FB_SHORT[st.active] ?? st.active} in use${since ? ` since ${since}` : ''}`, BOLD]]));
  else if (st.hold) lines.push(...leadLines(ind, [[`All full. ${firstBack(chain, now)}`, WARN]], w));
  for (const x of vendors.filter(unchecked)) lines.push(...leadLines(ind, [[`${FB_LONG[x.vendor] ?? x.vendor}: ${x.why ?? 'not checked yet'}.`, GREY]], w));
  for (const x of vendors.filter((v) => !v.usable)) lines.push(...leadLines(ind, [[`${FB_LONG[x.vendor] ?? x.vendor} is skipped${x.why ? `: ${x.why}` : ''}.`, GREY]], w));
  if (chain.problem) lines.push(...leadLines(ind, [[`${chain.problem}. desk reads it as ${chain.order.join(',') || 'none'}.`, WARN]], w));
  return lines;
}
// The order editor o opens: { on, items: [{ vendor, use }], at }, `at` 0 the switch and 1.. the
// vendors. Claude is fixed first; a vendor not in use keeps its place in the list, not in the order.
export function orderEditor(chain) {
  const order = chain?.order ?? [];
  const rest = ['go', 'codex'].filter((v) => !order.includes(v));
  return { on: !!chain?.on, items: [...order.map((vendor) => ({ vendor, use: true })), ...rest.map((vendor) => ({ vendor, use: false }))], at: 1 };
}
// What enter saves: { on, order }.
export const orderSaved = (ed) => ({ on: ed.on, order: ed.items.filter((x) => x.use).map((x) => x.vendor) });
// A key in the editor: -> 'save' | 'close' | null, moving `ed` in place. ↑↓ choose a row, shift+↑↓ move a
// vendor, space switches the chosen row on or off.
export function orderKey(ed, str, key) {
  const n = ed.items.length;
  if (key?.name === 'return' || key?.name === 'enter') return 'save';
  if (key?.name === 'escape') return 'close';
  if ((key?.name === 'up' || key?.name === 'down') && key.shift) {
    const i = ed.at - 1, j = i + (key.name === 'up' ? -1 : 1);
    if (i >= 0 && j >= 0 && j < n) { [ed.items[i], ed.items[j]] = [ed.items[j], ed.items[i]]; ed.at = j + 1; }
    return null;
  }
  if (key?.name === 'up' || key?.name === 'down') { ed.at = Math.max(0, Math.min(n, ed.at + (key.name === 'up' ? -1 : 1))); return null; }
  if (str === ' ') { if (ed.at === 0) ed.on = !ed.on; else ed.items[ed.at - 1].use = !ed.items[ed.at - 1].use; }
  return null;
}
// The editor's lines, as board 4 draws it: the switch, Claude always first, then each vendor with its
// place, on or off, and what it can do; a last line saying what happens when all are full.
export function orderLines(ed, chain, def, w = 104) {
  const cur = (i) => [ed.at === i ? '› ' : '  ', ed.at === i ? BOLD : null];
  const onOff = (v) => [v ? 'on ' : 'off', v ? GOOD : GREY];
  const claude = def?.tool === 'claude' ? planText(def) : 'Claude';
  let n = 1;
  const rows = ed.items.map((x, i) => {
    const why = chain?.vendors?.find((c) => c.vendor === x.vendor);
    const note = x.vendor === 'codex' ? 'edits only' : '';
    const skip = !x.use || !why ? '' : unchecked(why) ? 'not checked yet' : !why.usable ? `skipped${why.why ? `: ${why.why}` : ''}` : '';
    return segLine([cur(i + 1), [x.use ? `${++n}  ` : '-  ', x.use ? null : GREY], [pad(cut(fbLabel(chain, x.vendor), 18), 20), x.use ? null : GREY], onOff(x.use),
      ...(note || skip ? [[`   ${[note, skip].filter(Boolean).join(' · ')}`, GREY]] : [])]);
  });
  return [
    segLine([['  Order when Claude is full', BOLD]]),
    '',
    segLine([cur(0), ['Fall back  ', null], onOff(ed.on), [ed.on ? '' : '   when Claude is full, its repos wait for the reset', GREY]]),
    segLine([['  1  ', null], [pad(cut(claude, 18), 20), null], ['always first', GREY]]),
    ...rows,
    ...leadLines('  ', [['When every one in use is full, work waits for the first to come back. desk never uses a second account of the same vendor.', GREY]], w),
  ];
}

// What enter on the editor says it did.
const fallbackSaid = ({ on, order: o }) => (!on ? 'Fallback is off. When Claude is full, its repos wait for the reset.'
  : !o.length ? 'Fallback is on, but no vendor is in use. When Claude is full, its repos wait for the reset.'
    : `When Claude is full, new coding work now goes to ${o.map((v) => FB_LONG[v] ?? v).join(', then ')}, then waits.`);
const CHAIN_EVERY_MS = 5000;
const SAY_UNREAD = 'the fallback setting could not be read. desk-env subscription fallback says why.';
// The editor's keys line.
const ORDER_KEYS = '↑↓ choose · shift+↑↓ move · space on or off · enter save · esc cancel';

// desk-q's side of it: `repos()` the repos read, `clock()`, `say(msg)` the footer, `busy()` while a save
// runs, `save(args, said, undo, run)` desk-q's saveLogin, `ends(run)` its endsReread, `newer()` whether
// R restarts. -> { order, chain(now), stale(), close(), open(), input(str, key) }; `order` is the open
// editor's { on, items, at, from }, null while closed.
export function fallbackControl({ repos, clock, say, busy, save, ends, newer, goChecks }) {
  // The chain, read again at most every few seconds as each key draws Usage again, and at once after
  // any desk-env write (stale): it reads the subscriptions and the machine profile.
  let read = null;
  const c = { order: null, keys: ORDER_KEYS };
  c.stale = () => { read = null; };
  c.close = () => { c.order = null; };
  c.chain = (now) => {
    if (read && now - read.at < CHAIN_EVERY_MS && now >= read.at) return read.chain;
    let chain = null;
    try { rereadChangedMachineProfile(); } catch { /* read as last read */ }
    try { chain = fallbackChain({ state: newestFallbackState(withOthers(repos()).flatMap((x) => (x.batches ?? [x]).map((b) => b.stateDir))), now, goChecks }); } catch { /* unreadable: no chain line */ }
    read = { at: now, chain };
    return chain;
  };
  // The rows written as desk-env subscription fallback writes them: `args` [{ on, order }], answered as
  // a desk-env run is.
  const write = ends((args, cb) => {
    let r;
    read = null;
    try { r = setVendorFallback(args[0]); } catch (e) { r = { refused: String(e?.message ?? e) }; }
    cb(r.refused ? { code: 1, err: r.refused.replace(/^desk-env subscription fallback: /, '') } : { code: 0 });
  });
  // o on Usage: the editor opens on the chain as it stands, read afresh.
  c.open = () => {
    if (busy()) { say('Still saving the last change.'); return; }
    read = null;
    const chain = c.chain(clock());
    if (!chain) { say(`The fallback setting can't be changed here: ${SAY_UNREAD}`); return; }
    c.order = orderEditor(chain);
    c.order.from = orderSaved(c.order);
    say('');
  };
  // A key while the editor is open: true where it was the editor's. ←→, tab and q close it and go on to
  // do what they do anywhere, as the other Usage menus' do (desk-q listKey).
  c.input = (str, key) => {
    if (['left', 'right', 'tab'].includes(key.name) || str === 'q' || (str === 'R' && newer())) { c.order = null; say(''); return false; }
    const k = orderKey(c.order, str, key);
    if (k === 'close') { c.order = null; say(''); }
    if (k !== 'save') return true;
    const next = orderSaved(c.order), from = c.order.from;
    c.order = null;
    // Only what was changed in the editor is written, over the setting as it stands now, read afresh:
    // another terminal or the Desk app may have changed the rest while the editor was open, and that
    // change stands. Undo puts back what was written. An order desk could not read is written again as
    // read, so enter clears the warning.
    read = null;
    const now = c.chain(clock());
    if (!now) { say(`Not saved: ${SAY_UNREAD}`); return true; }
    const was = orderSaved(orderEditor(now));
    const onSet = next.on !== from.on && next.on !== was.on;
    const orderSet = (next.order.join() !== from.order.join() || !!now.problem) && (next.order.join() !== was.order.join() || !!now.problem);
    if (!onSet && !orderSet) { say('Nothing changed.'); return true; }
    const pick = (x) => ({ ...(onSet ? { on: x.on } : {}), ...(orderSet ? { order: x.order } : {}) });
    const after = { on: onSet ? next.on : was.on, order: orderSet ? next.order : was.order };
    save([pick(next)], `✓ ${fallbackSaid(after)} u undoes.`, { args: [pick(was)], said: `✓ Back as it was. ${fallbackSaid(was)}`, run: write }, write);
    return true;
  };
  return c;
}
