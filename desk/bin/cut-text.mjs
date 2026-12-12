// Shortening text for a record or a line. `s.slice(0, n)` counts UTF-16 units, so a cut inside an emoji
// leaves half of it, a lone surrogate, which JSON.parse reads and jq refuses. The static stage's `cuts`
// check (tests/text_cuts.mjs) fails a text cut in desk/bin that does not come through here.

// The first n units of s, less a trailing high surrogate.
export const cutText = (s, n) => s.slice(0, n).replace(/[\uD800-\uDBFF]$/, '');

// s, or where it is longer than n units, cut to end in an ellipsis within n.
export const clipText = (s, n) => (s.length > n ? `${cutText(s, n - 1)}…` : s);

// JSON.stringify's replacer for output another program reads: each half of a pair, from text cut before
// it was saved, as U+FFFD.
export const wellFormed = (_, v) => (typeof v === 'string' ? v.toWellFormed() : v);
