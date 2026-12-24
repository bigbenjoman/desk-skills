// The offline cloud integration suite simulates a qualified adapter so its legacy
// session lifecycle remains covered. The real policy is tested without this hook.
import { registerHooks } from 'node:module';
import { existsSync, realpathSync } from 'node:fs';
import { delimiter, join } from 'node:path';

const stub = process.env.DESK_TEST_CLOUD_STUB;
const claude = (process.env.PATH ?? '').split(delimiter).map((dir) => join(dir, 'claude')).find(existsSync);
if (!stub || !claude || realpathSync(stub) !== realpathSync(claude)) throw new Error('Cloud fixture requires its offline Claude stub on PATH');
const root = new URL('../desk/bin/', import.meta.url).href;
const callers = new Set(['cloud-worker.mjs', 'cloud-env.mjs', 'pass/start-cloud.mjs'].map((path) => root + path));
const qualified = 'data:text/javascript,' + encodeURIComponent('export const claudeHold = () => null;');
registerHooks({ resolve(specifier, context, next) {
  const resolved = next(specifier, context);
  if (callers.has(context.parentURL) && resolved.url === root + 'worker-policy.mjs') {
    return { url: qualified, shortCircuit: true };
  }
  return resolved;
} });
