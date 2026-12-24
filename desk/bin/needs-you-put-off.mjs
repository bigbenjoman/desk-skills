// The items put off, as needs-you.mjs `list --json` gives them in `put_off_items`, apart from `items`.
import { resolve } from 'node:path';
import { itemTicket } from './needs-you-shared.mjs';
import { limitName } from './usage-limit.mjs';

// The batch a put-off item is named by: its own where that batch's register keeps it, else the repo's
// name. An item kept anywhere else is the repo's (a health hold, a step: the standing batch's register) or
// the machine's (the upload page, a sign-in: desk's home), and the batch it is listed under is whichever
// came first, which differs between a list of every repo and a list of one. The bring-back route goes by
// this name to the register that holds the entry.
const offBatch = ({ r, putOffDir: dir }) => (dir && resolve(dir) !== resolve(r.stateDir) ? r.repo : r.word);

// One item of collect's `offList`, `entry` being the not-now entry that holds it: `put_off_at` and `until`
// are that entry's `at` and deadline, `key` the item key desk-ui's bring-back route takes, and `entry_key`
// the key the register keeps the entry under, which the route clears.
export const offJson = (i) => ({ id: `${i.r.word}:${i.t.key}:${i.kind}`, kind: i.kind, repo: i.r.repo, batch: offBatch(i), key: i.t.key,
  ticket: itemTicket(i), question: i.need, by: i.entry?.by ?? null, put_off_at: i.entry?.at ?? null, until: i.entry?.deadline ?? null,
  entry_key: i.entry?.key ?? null });

export const usagePutOffNote = (type) => `noted: the batch carries on by itself once ${limitName(type)} lifts, and this hold is not shown again; a new hold is.`;
