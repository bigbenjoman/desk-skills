// The person's answer to a park asking desk to add packages (dep-install.mjs), kept on the park as
// `install`: { yes, by, at, for }, `for` being the request it answered. The pass adds the packages only on
// a yes recorded here, and only for that request. An answer by the decider, a default, or an earlier
// answer applied again records none, and a later park starts with none, so each set is asked about.
import { approvesStep } from './batch-state.mjs';
import { INSTALL_ID, packagesText } from './dep-install.mjs';

const requestKey = (params) => JSON.stringify([params?.packages ?? [], params?.dir ?? '.', params?.dev === true]);
export const installPark = (t) => t?.state === 'parked' && t.park?.clears_when?.kind === 'host-action' && t.park.clears_when.handler === INSTALL_ID;

// A yes to the packages as asked: one that opens with a yes and holds nothing else but these words and
// the packages themselves, all of them where it names any. Any other word may be a condition or a
// refusal ("Yes, after checking the licence", "Yes to zod"), so it is an answer for the worker.
const YES_WORDS = /^(?:yes|yep|y|approved?|ok|okay|go|ahead|do|confirm|confirmed|granted|sure|please|thanks|thank|you|add|install|it|them|these|those|both|all|the|packages?|and)$/i;
function saysYes(text, params) {
  if (!approvesStep(text)) return false;
  const words = String(text).split(/[\s,;:()`'"]+/).map((w) => w.replace(/[.!]+$/, '')).filter(Boolean);
  const named = new Set(words.filter((w) => params.packages.includes(w)));
  return words.every((w) => named.has(w) || YES_WORDS.test(w)) && (!named.size || named.size === params.packages.length);
}

// What an answer to ticket `t`'s park says of the packages it asks for, or null where it is no such park
// or the answer is not the person's own (`by`, as answer.mjs names it). `who` is their name.
export function installAnswer({ t, text, approve = false, by, who, at }) {
  if (!installPark(t) || by !== 'person') return null;
  const { params } = t.park.clears_when;
  return { yes: approve || saysYes(text, params), by: who || 'the person running desk', at, for: requestKey(params) };
}

// The person's answer to the request ticket `t` is parked on now, or null.
export const installSaid = (t) => (installPark(t) && t.park.install?.for === requestKey(t.park.clears_when.params) ? t.park.install : null);

// What is said once it is answered, and what an answer does while it is not; null for any other park.
export function installSaidText(t) {
  const said = installSaid(t);
  if (!said) return null;
  return said.yes ? `approved: the next pass adds ${packagesText(t.park.clears_when.params)} to its branch with package scripts off, then sends it back to a worker.`
    : 'answer recorded. It is not a plain yes, so nothing is installed: the next pass sends it back to a worker with your answer.';
}
export const installWhy = (t) => (installPark(t) && t.park.gate?.asked
  ? `say yes and the next pass adds ${packagesText(t.park.clears_when.params)} with package scripts off; any other answer installs nothing and goes to its worker` : null);
