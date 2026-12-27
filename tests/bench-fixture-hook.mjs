// Refuses to load unless the claude and codex first on PATH are the suite's own stubs. The bench runs on
// the real model check; only the two evals, whose Claude sessions are still held, have the hold taken out.
import { registerHooks } from 'node:module';
import { existsSync, realpathSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const bin = process.env.DESK_TEST_BENCH_BIN;
for (const name of ['claude', 'codex']) {
  const first = (process.env.PATH ?? '').split(delimiter).map((dir) => join(dir, name)).find(existsSync);
  if (!bin || !first || realpathSync(join(bin, name)) !== realpathSync(first)) throw new Error('Bench fixture requires both offline stubs on PATH');
}
const root = process.env.DESK_TEST_BENCH_ROOT ? pathToFileURL(realpathSync(process.env.DESK_TEST_BENCH_ROOT) + '/').href : new URL('../desk/bin/', import.meta.url).href;
const callers = new Set(['skill-eval.mjs', 'finder-eval.mjs'].map((name) => root + name));
const qualified = 'data:text/javascript,' + encodeURIComponent('export const claudeHold = () => null;');
registerHooks({ resolve(specifier, context, next) {
  const resolved = next(specifier, context);
  if (callers.has(context.parentURL) && resolved.url === root + 'worker-policy.mjs') {
    return { url: qualified, shortCircuit: true };
  }
  return resolved;
} });
