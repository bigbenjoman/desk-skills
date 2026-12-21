// A PR shown as merging promises a merge driver that owns it: the repo's driver points the lock of each
// batch it covers, so with none holding the batch's lock (desk-q-model.mjs holdContext `driverLive`), the
// row says so rather than reading as moving for days with nothing merging it. That holds for any batch,
// one a session merges for or with no merge grant included: neither has a driver either. It goes ahead of
// the row's reason, which the queue's narrow cell cuts short.
// The row's group and the warning colour come from desk-q-model.mjs (groupOf, WARN), which imports this.
export const noDriverSegs = (ctx, group, sgr) => (group === 'merging' && ctx?.driverLive === false ? [['no merge driver is running', sgr], [' · ', null]] : []);
