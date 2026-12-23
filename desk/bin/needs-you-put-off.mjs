// The items put off, as needs-you.mjs `list --json` gives them in `put_off_items`, apart from `items`.
import { resolve } from 'node:path';
import { itemTicket, standingDir } from './needs-you-shared.mjs';
import { limitName } from './usage-limit.mjs';

// The batch a put-off item is named by: the one whose register keeps it. An item that is the repo's (a
// health hold, a step) is kept in the standing batch's, so it names that batch, not the one it is listed
// under: that is whichever came first, which differs between a list of every repo and a list of one, and
// the bring-back route finds in its own list the item the Inbox names.
const offBatch = ({ r, putOffDir: dir }) => (r.batch != null && dir && resolve(dir) === resolve(standingDir(r)) ? r.repo : r.word);

// One item of collect's `offList`, `entry` being the not-now entry that holds it: `put_off_at` and `until`
// are that entry's `at` and deadline, `key` the item key desk-ui's bring-back route takes, and `entry_key`
// the key the register keeps the entry under, which the route clears.
export const offJson = (i) => ({ id: `${i.r.word}:${i.t.key}:${i.kind}`, kind: i.kind, repo: i.r.repo, batch: offBatch(i), key: i.t.key,
  ticket: itemTicket(i), question: i.need, by: i.entry?.by ?? null, put_off_at: i.entry?.at ?? null, until: i.entry?.deadline ?? null,
  entry_key: i.entry?.key ?? null });

export const usagePutOffNote = (type) => `noted: the batch carries on by itself once ${limitName(type)} lifts, and this hold is not shown again; a new hold is.`;
