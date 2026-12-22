// The items put off, as needs-you.mjs `list --json` gives them in `put_off_items`, apart from `items`.
import { itemTicket } from './needs-you-shared.mjs';
import { limitName } from './usage-limit.mjs';

// One item of collect's `offList`, `entry` being the not-now entry that holds it: `put_off_at` and `until`
// are that entry's `at` and deadline, `key` the item key desk-ui's bring-back route takes, and `entry_key`
// the key the register keeps the entry under, which the route clears.
export const offJson = (i) => ({ id: `${i.r.word}:${i.t.key}:${i.kind}`, kind: i.kind, repo: i.r.repo, batch: i.r.word, key: i.t.key,
  ticket: itemTicket(i), question: i.need, by: i.entry?.by ?? null, put_off_at: i.entry?.at ?? null, until: i.entry?.deadline ?? null,
  entry_key: i.entry?.key ?? null });

export const usagePutOffNote = (type) => `noted: the batch carries on by itself once ${limitName(type)} lifts, and this hold is not shown again; a new hold is.`;
