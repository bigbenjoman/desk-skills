// What needs-you's list says after its item count: the items put off, and what moves without the person.
import { holdingText } from './needs-you-holds.mjs';
import { waitingText } from './needs-you-waiting.mjs';
import { flakyKeptText } from './pass/repair-flaky.mjs';

// The put-off count, after the item count: they are not listed again until their inputs change.
export const putOffLine = (c) => (c.putOff ? ` ${c.putOff} put off with not-now, left out until ${c.putOff === 1 ? 'it changes' : 'they change'}.` : '');

// The PRs that move without the person, on the same line, in desk-q's words for its Merging row.
// A claimed check something waits on says what, and for how long (holdingText).
export const movingLine = (c, now = Date.now()) => (c.moving ?? []).map((m) => ` Moves without you: PR #${m.pr} (${m.key}${c.named ? '' : `, ${m.r.name}`}), ${m.text}.`).join('')
  + flakyKeptText(c.flaky, c.named)
  + (c.checking ?? []).map((i) => ` Checking (${i.claim.session ?? i.claim.person}): ${i.t.key}${c.named ? '' : `, ${i.r.name}`}, ${i.kind === 'ask' ? 'a stopped flow' : 'a check after merge'} ${i.claim.person ? 'claimed for them' : 'that session took on'}${i.holding ? `, ${holdingText(i.holding, now)}` : ''}.`).join('')
  + (c.waiting ?? []).map((i) => waitingText(i, c.named)).join('')
  + (c.claimed ?? []).map((i) => ` Claimed by session ${i.session}: ${i.t.key}${c.named ? '' : ` (${i.r.name})`}, parked on "${i.need}"${i.resume
    ? `; once its step is done, record ${i.r.word} ${i.t.key} resume "<what was done>" hands it back to a worker and drops the claim` : ''}.`).join('')
  + (c.held ?? []).map((h) => ` Held by the orchestrator: ${h.key}${c.named ? '' : ` (${h.r.name})`}, ${h.text}.`).join('')
  + (c.fixing ?? []).map((f) => ` Waiting on a fix: ${f.key}${c.named ? '' : ` (${f.r.name})`}, whose check after merge failed, on ${f.on.join(' and ')}.`).join('')
  + (c.usage ?? []).map((u) => ` Lifts by itself${c.named ? '' : ` (${u.r.name})`}: ${u.text}.`).join('');
