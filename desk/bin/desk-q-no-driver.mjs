// A PR shown as merging promises a merge driver that owns it: the repo's driver points the lock of each
// batch it covers, so with none holding the batch's lock (desk-q-model.mjs holdContext `driverLive`), the
// row says so rather than reading as moving for days with nothing merging it. That holds for any batch,
// one a session merges for or with no merge grant included: neither has a driver either. It goes ahead of
// the row's reason, which the queue's narrow cell cuts short.
// The row's group and the colours come from desk-q-model.mjs (groupOf, WARN, YOU), which imports this.
export const noDriver = (ctx, group) => group === 'merging' && ctx?.driverLive === false;
export const NO_DRIVER = 'no merge driver is running';
export const noDriverSegs = (ctx, group, sgr) => (noDriver(ctx, group) ? [[NO_DRIVER, sgr], [' · ', null]] : []);

// On a PR only a person merges, `person` ("only a person merges it") leads and its held `files` follow, so
// with no driver (`none`) the short note goes between the two, ahead of a file list of any length. A row
// with fewer than both phrases' columns (`room`) puts the note first, since the cut would take it.
const SHORT = 'no driver running';
export function personMergeSegs(person, files, none, { room = Infinity, you, warn }) {
  const rest = [[`: ${files.join(', ')}`, you], [' · ', null]];
  if (!none) return [[person, you], ...rest];
  const both = [[person, you], [', ', null], [SHORT, warn]];
  // One column is kept for the … a cut row ends with.
  if (both.reduce((n, [s]) => n + s.length, 0) < room) return [...both, ...rest];
  return [[SHORT, warn], [', ', null], [person, you], ...rest];
}
