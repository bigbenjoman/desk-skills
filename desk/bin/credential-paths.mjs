// Where this computer's sign-ins are kept, for what desk runs without them: a reviewer's or an endpoint
// worker's deny rules (worker-endpoint.mjs credentialDenies) and a follow step's desk session
// (follow-scratch.mjs).
import { join, resolve } from 'node:path';
import { HOME, configValues, deskConfigRoot, isNone, readSubs } from './desk-env.mjs';
import { envFileRels } from './desk-lines.mjs';
import { ENDPOINT_KINDS, isEndpointKind } from './endpoint-subscriptions.mjs';
import { CLOUD_FILES } from './env-secrets.mjs';
import * as logins from './logins.mjs';

const CREDENTIALS = Object.freeze({ claude: ['.credentials.json', 'CLAUDE_CONFIG_DIR'], codex: ['auth.json', 'CODEX_HOME'] });
const SIGN_INS = Object.freeze([...CLOUD_FILES, '.ssh', '.git-credentials', '.npmrc']);

// The §4 Env files paths, relative to a checkout.
export const envFileRows = () => { try { const v = configValues('env-files'); return isNone(v) ? [] : envFileRels(v); } catch { return []; } };

// The credentials file of every Claude and Codex login (the default, each folder under the logins folder,
// as a `*`, each row of subscriptions.md, removed ones too, and this session's own), every endpoint
// subscription's key, desk's own config folder, where every repo's tokens are, and the user's cloud, git
// and package sign-ins. `folder(d)` gives the forms of a logins folder to list.
export function credentialPaths(folder = (d) => [d]) {
  const subs = readSubs(logins);
  const listed = [...subs.logins, ...subs.go, ...subs.removed];
  const files = Object.entries(CREDENTIALS).flatMap(([tool, [file, variable]]) => [
    logins.defaultLogin(tool).dir, ...folder(logins.loginsFolder(tool)).map((d) => join(d, '*')),
    ...listed.filter((l) => l.tool === tool).map((l) => l.dir), ...(process.env[variable] ? [resolve(process.env[variable])] : [])].map((d) => join(d, file)));
  const keys = [...ENDPOINT_KINDS.map(logins.keysFolder), ...listed.filter((l) => isEndpointKind(l.tool)).map((l) => l.dir)];
  return [...files, ...keys, deskConfigRoot(), ...SIGN_INS.map((f) => join(HOME, f))];
}
