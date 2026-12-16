// The brief's section on what triage settled for a worker starting fresh (pass/start-local.mjs reads
// it through the context): `state` is the batch's state directory.
import { coverageBrief } from '../batch-state.mjs';
import {
  ticketCalls,
  triageCalls,
} from '../decisions.mjs';
import { readDecisions } from '../digest.mjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// What triage settled for the worker: the calls it took on their recommendation (logged as decisions
// when the ticket was admitted, and overridden since where the person did so in the digest), and, where
// it found every criterion already met, a verify-only task, and the code it found already covering
// part of the ticket.
export const triageBrief = (state, t) => {
  let r = null;
  try { r = JSON.parse(readFileSync(join(state, 'triage', `${t.key}.json`), 'utf8')); } catch { return ''; }
  const overridden = ticketCalls(readDecisions(state), t.key).taken.filter((d) => d.was !== undefined);
  const taken = triageCalls(r).taken.map((d) => {
    const o = overridden.find((x) => x.question === d.question && x.was === d.chose);
    return o ? { ...d, chose: o.chose, was: o.was } : d;
  });
  return [
    ...(taken.length ? [
      '## Calls triage took',
      '',
      'Build these as chosen: each is logged as a decision. List them under `Decisions taken` in the PR.',
      ...taken.map((d) => `- ${d.question}: "${d.chose}"${d.was !== undefined ? ` (the person overrode triage's "${d.was}")` : ''} (${d.category}; the other options: ${d.options.filter((o) => o !== d.chose).join(', ')})`),
      '',
    ] : []),
    ...(r?.verify_only === true ? [
      '## Verify-only',
      '',
      'Triage found every acceptance criterion already met on the base:',
      ...(Array.isArray(r.already_met) ? r.already_met : []).map((m) => `- ${m}`),
      '',
      'Prove each criterion with a test that exercises it. Change code only where a test shows a criterion is not met, and say in the PR which criteria were already met and where.',
      '',
    ] : []),
    ...coverageBrief(r),
  ].join('\n');
};
