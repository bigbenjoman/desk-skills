// fs.watch over a whole folder tree, called as fs.watch(root, { recursive: true }, listener) is.
// On Linux, Node before 24.22 stops hearing a file once a rename replaces it, which is how desk writes
// a queue, so there each folder has a watch of its own: a folder's watch outlives the files in it.
// `wants(folder)`, a path under the root, says whether to watch that folder; the native watch ignores it.
import { EventEmitter } from 'node:events';
import { lstatSync, readdirSync, watch } from 'node:fs';
import { join, sep } from 'node:path';

export function watchTree(root, { wants = () => true } = {}, listener = () => {}) {
  if (process.platform !== 'linux') return watch(root, { recursive: true }, listener);
  const tree = new EventEmitter();
  const folders = new Map(); // path under the root -> FSWatcher
  let closed = false;
  const drop = (folder) => {
    for (const [path, w] of folders) if (path === folder || path.startsWith(folder + sep)) { w.close(); folders.delete(path); }
  };
  tree.close = () => { closed = true; for (const w of folders.values()) w.close(); folders.clear(); };
  const isFolder = (path) => { try { return lstatSync(join(root, path)).isDirectory(); } catch { return false; } };
  function heard(folder, type, name) {
    if (closed) return;
    const path = name == null ? null : join(folder, String(name));
    listener(type, path);
    // A rename is a name made, removed or replaced: the folder that had it is no longer the one watched.
    if (type !== 'rename' || path == null || closed) return;
    drop(path);
    try { if (isFolder(path)) add(path); } catch (e) { tree.emit('error', e); }
  }
  // Watched before it is listed, so a folder made in between is heard.
  function add(folder) {
    if (folders.has(folder) || (folder && !wants(folder))) return;
    try {
      const w = watch(join(root, folder), (type, name) => heard(folder, type, name));
      w.on('error', (e) => tree.emit('error', e));
      folders.set(folder, w);
      for (const e of readdirSync(join(root, folder), { withFileTypes: true })) if (e.isDirectory()) add(join(folder, e.name));
    } catch (e) {
      if (!folder || !['ENOENT', 'ENOTDIR'].includes(e.code)) throw e;
      drop(folder); // removed while it was being added
    }
  }
  try { add(''); } catch (e) { tree.close(); throw e; }
  return tree;
}
