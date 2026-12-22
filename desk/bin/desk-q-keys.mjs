import { BOLD, DIM, SUPPLIER_BILL, segLine } from './desk-q-model.mjs';

// A keys line, each key bold: "↑↓ select · enter open · q quit". One wider than the terminal goes on
// two, "move" (select, open, view, back, scroll) then "act" (the rest), each breaking between keys
// rather than losing the last ones.
const KEY = /^(←→ or 1–7|\+ −|1 2 3 4|1 2 3|\S+) (.+)$/;
const MOVES_ON = new RegExp(`^(select|choose|open(?! the bill|${Object.values(SUPPLIER_BILL).map((t) => ` ${t}`).join('|')})|view|back|scroll)\\b`);
export function keyLines(s, w) {
  const items = s.split(' · ').map((k) => { const m = KEY.exec(k); return m ? [m[1], m[2]] : [k, '']; });
  const text = (list) => list.map(([k, d]) => (d ? `${k} ${d}` : k)).join(' · ');
  const line = (lead, list) => segLine([[lead, DIM], ...list.flatMap(([k, d], i) => [...(i ? [[' · ', null]] : []), [k, BOLD], [d ? ` ${d}` : '', null]])]);
  if (text(items).length <= w) return [line('', items)];
  return [['move  ', items.filter(([, d]) => MOVES_ON.test(d))], ['act   ', items.filter(([, d]) => !MOVES_ON.test(d))]].flatMap(([lead, list]) => {
    const out = [];
    let cur = [];
    for (const it of list) {
      if (cur.length && lead.length + text([...cur, it]).length > w) { out.push(line(out.length ? ' '.repeat(lead.length) : lead, cur)); cur = []; }
      cur.push(it);
    }
    if (cur.length) out.push(line(out.length ? ' '.repeat(lead.length) : lead, cur));
    return out;
  });
}

// Keys while the add panel is waiting for a subscription to be signed in or its key to arrive.
// `keyKind(tool)` is whether that kind is added by saving a key file (an endpoint subscription).
export function addingKeys(adding, selected, rows, keyKind) {
  const row = rows.find((x) => x.id === selected);
  const remove = selected === 'adding' ? 'x cancel add · ' : row?.sub ? 'x remove · ' : '';
  const copy = keyKind(adding.tool) ? 'y copy the path' : 'y copy command';
  return `↑↓ select · ${remove}1 2 3 4 choose a kind · ${copy} · esc stop adding`;
}
