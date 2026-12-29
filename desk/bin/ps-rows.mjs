// Reading the process table: desk's one `ps` call and its parser, and who holds a file open. Node's
// own modules only, so lock-caller-watch.mjs, which every locked run starts, loads nothing else to
// read it. desk-env.mjs psRows is this with its build memo on top.
import { spawnSync } from 'node:child_process';
import { readdirSync, readlinkSync, realpathSync } from 'node:fs';

// Every process's command line can carry a worker's whole prompt, so the list runs to megabytes.
const PS_MAX_BUFFER = 64 * 1024 * 1024;
const PS_NUMERIC = new Set(['pid', 'ppid', 'pgid', 'rss']);
// `ps` output for `columns` (e.g. 'pid=,args=') as one object per process keyed by column name:
// every column but the last is one word, the last runs to the end of the line. pid, ppid, pgid and
// rss are numbers, matched as digits. A line of another shape is skipped, so a line of a multi-line
// command line fails at its first word. The last column is matched greedily and trimmed after: a
// lazy match crawls a command line megabytes long one character at a time.
export function parsePs(text, columns) {
  const names = columns.split(',').map((c) => c.replace(/=.*$/, ''));
  const word = (n) => (PS_NUMERIC.has(n) ? '(\\d+)' : '(\\S+)');
  const lastCol = names.at(-1);
  const re = new RegExp(`^\\s*${names.slice(0, -1).map((n) => `${word(n)}\\s+`).join('')}${PS_NUMERIC.has(lastCol) ? '(\\d+)' : '(.*)'}\\s*$`);
  const last = names.length;
  const rows = [];
  for (const line of String(text).split('\n')) {
    const m = re.exec(line);
    if (!m || !line.trim()) continue;
    m[last] = m[last].trimEnd();
    rows.push(Object.fromEntries(names.map((n, i) => [n, PS_NUMERIC.has(n) ? Number(m[i + 1]) : m[i + 1]])));
  }
  return rows;
}

// Every process, or with `pids` only those. With `environ`, each command line is followed by its environment.
export const psArgs = (columns, pids, environ = false) => {
  if (environ) return pids ? ['eww', '-o', columns, '-p', pids.join(',')] : ['axeww', '-o', columns];
  return pids ? ['-o', columns, '-p', pids.join(',')] : ['-ww', '-axo', columns];
};
// One `ps` for `columns`, as spawnSync's result. `env` adds to ps's environment; `pids` and `environ`
// are psArgs's, and `timeout` (ms) ends a ps that hangs.
export const runPs = (columns, env = {}, { pids, timeout, environ } = {}) => spawnSync('ps', psArgs(columns, pids, environ), { encoding: 'utf8', maxBuffer: PS_MAX_BUFFER, timeout, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });

// Every process, read whole from one `ps`. Throws when ps cannot be read, rather than giving a
// partial or empty list. `env` adds to ps's environment (e.g. TZ and LC_ALL for lstart); `run` gives
// ps's result for (columns, env), runPs by default.
export function psRows(columns, env = {}, run = runPs) {
  const r = run(columns, env);
  if (r.error || r.status !== 0) {
    const why = r.error?.code ?? r.error?.message ?? (`${r.stderr ?? ''}`.trim().split('\n').pop() || `exit ${r.status ?? r.signal}`);
    throw new Error(`ps could not be read (${why})`);
  }
  return parsePs(r.stdout, columns);
}

// The pids holding a file open: lsof, else /proc. Null when neither can be read.
export function fileHolders(path) {
  const r = spawnSync('lsof', ['-w', '-t', '--', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (!r.error) {
    const pids = (r.stdout ?? '').split(/\s+/).filter((p) => /^\d+$/.test(p)).map(Number);
    // lsof exits 1 both for "no process" and for an error; an error writes to stderr.
    if (pids.length || (r.status === 1 && !`${r.stderr ?? ''}`.trim())) return pids;
  }
  try {
    const target = realpathSync(path);
    return readdirSync('/proc').filter((d) => /^\d+$/.test(d)).filter((d) => {
      try { return readdirSync(`/proc/${d}/fd`).some((fd) => { try { return realpathSync(readlinkSync(`/proc/${d}/fd/${fd}`)) === target; } catch { return false; } }); } catch { return false; }
    }).map(Number);
  } catch { return null; }
}
