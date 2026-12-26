// Whether the script `metaUrl` (its import.meta.url) is `started`, the path this process was started to run
// (its second argument; undefined for none).
// ~/.claude/desk/bin is a link to the current release, which an install can move while the script's modules
// load. The path it was started by then resolves into the new release and the module's own is in the old one,
// so the same file in two releases of one folder counts as the same script. Comparing resolved paths alone
// would read such a run as an import.
import { realpathSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const anyRelease = (path) => path.replace(/\/releases\/[^/]+\//, '/releases/*/');

export function isMain(metaUrl, started) {
  if (!started) return false;
  const self = fileURLToPath(metaUrl);
  try { return anyRelease(realpathSync(started)) === anyRelease(realpathSync(self)); }
  catch { return basename(started) === basename(self); } // the release now current has no such script, or the old one is gone
}
