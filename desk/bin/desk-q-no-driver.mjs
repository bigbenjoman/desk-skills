// A PR shown as merging promises a merge driver that owns it: the repo's driver points the lock of each
// batch it covers, so with none holding the batch's lock (desk-q-model.mjs holdContext `driverLive`), the
// row says so rather than reading as moving for days with nothing merging it. Only where desk merges
// for the batch (holdContext `merges`): a batch a session merges for already says it waits on whoever
// does (batchMergesText), and one with no grant is merged by nobody desk starts.
// The row's group and the warning colour come from desk-q-model.mjs (groupOf, WARN), which imports this.
export const NO_DRIVER = 'no merge driver is running';
export const noDriverSegs = (ctx, group, sgr) => (group === 'merging' && ctx?.merges && ctx.driverLive === false ? [[` · ${NO_DRIVER}`, sgr]] : []);
