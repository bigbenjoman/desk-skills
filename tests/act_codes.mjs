// What a suite's own cases say of the act codes (step-acts.mjs) desk's calls carry: `coded` gives a
// module's exports with each call that puts a PR to the person noted as its function returns or yields it.
import { isAct } from '../desk/bin/step-acts.mjs';

const asked = [];
// A draft's calls that go to a worker first and to the person once no try is left (undraft.mjs undraftCall).
const LATER = ['findings', 'conflict', 'checks', 'review'];
const toPerson = (c) => ['person', 'stuck'].includes(c?.call) || (LATER.includes(c?.call) && !!c.action);
const note = (by, r) => {
  for (const c of [r, r?.rec]) if (toPerson(c)) asked.push({ by, act: c.act, why: c.why });
  return r;
};
function* noted(by, it) {
  let sent;
  for (;;) {
    const r = it.next(sent);
    note(by, r.value);
    if (r.done) return r.value;
    sent = yield r.value;
  }
}
const isStep = (r) => typeof r?.next === 'function' && typeof r[Symbol.iterator] === 'function';
export const coded = (mod) => Object.fromEntries(Object.entries(mod).map(([name, x]) => [name,
  typeof x !== 'function' ? x : (...a) => { const r = x(...a); return isStep(r) ? noted(name, r) : note(name, r); }]));
// The calls noted so far: { asked: how many, uncoded: those with no code the map knows }.
export const actCodes = () => ({ asked: asked.length, uncoded: asked.filter((c) => !isAct(c.act)) });
