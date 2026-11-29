// "1 commit", "3 updates".
export const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
// "a", "a and b", "a, b and c".
export const andList = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
// A commit as the window shows it: its first 8 characters.
export const short = (sha) => String(sha ?? '').slice(0, 8);
