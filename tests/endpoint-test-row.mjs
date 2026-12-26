// A test-only endpoint subscription kind, added to the table (endpoint-subscriptions.mjs) through
// DESK_TEST_ENDPOINT_SUBSCRIPTIONS, which the table reads once, when it is first imported, and only
// under a test HOME (tests/run.sh gives every suite one). A suite that statically imports a desk module
// imports this first, so the row is set before the table is read; one that sets HOME or the row's
// endpoint itself calls testRowEnv before its first dynamic import instead.
export const TP_KIND = 'test-provider';
export const TP_LABEL = 'Test Provider';
export const testRow = (endpoint = 'https://test-provider.invalid/anthropic') => ({ kind: TP_KIND, label: TP_LABEL, short: 'Test', keys: 'test-logins', endpoint });
export const testRowEnv = (endpoint) => { process.env.DESK_TEST_ENDPOINT_SUBSCRIPTIONS = JSON.stringify([testRow(endpoint)]); };
if (!process.env.DESK_TEST_ENDPOINT_SUBSCRIPTIONS) testRowEnv();
