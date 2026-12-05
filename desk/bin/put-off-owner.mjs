// Who owns a put-off on the needs-you list, and how long a put-off item stays listed. An item that
// holds other tickets is put off only with an owner named; one that holds none is put off as it is.

// A put-off item is listed anyway, first, while this many held tickets wait behind it.
export const HOLDS_BACK = 1;

const tickets = (n) => (n === 1 ? '1 ticket' : `${n} tickets`);

// The owner a not-now or waiting names in its text, or null.
export const ownerOf = (text) => String(text ?? '').trim() || null;

// Why putting off an item with `behind` held tickets waiting behind it is refused, with no `owner`; null
// where it is taken.
export const unownedRefusal = (behind, owner, verb = 'not-now') => (behind > 0 && !owner
  ? `it holds ${tickets(behind)}, so putting it off names who owns it: ${verb} "<owner>". Nothing was recorded.`
  : null);

// A put-off item's words while `n` held tickets wait behind it.
export const holdingWords = (n) => `${n === 1 ? '1 ticket waits' : `${n} tickets wait`} behind it, so it is listed though you put it off`;
// What a reply putting an item off adds while `n` held tickets wait behind it.
export const stillWords = (n) => (n >= HOLDS_BACK ? ` It is still listed while any ticket waits behind it (${n === 1 ? '1 does' : `${n} do`} now).` : '');
