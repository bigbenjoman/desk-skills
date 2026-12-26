// tests/run.sh's job tokens: with the machine profile's job-tokens row on, each suite run.sh starts
// holds one token from the broker's job pool (leases.mjs, slot job), test-lock-slots x test-cap across
// the machine, so the suites running at once are bounded per suite rather than per whole run.
//
//   node job-token.mjs lever                                  # on or off; a value but on or off is off
//   node job-token.mjs take --pid <owner> --worktree <dir> [--timeout <s>] [--as <caller>] -- <suite>
//                                                             # waits for a token; prints its id
//   node job-token.mjs release <id> --pid <owner>             # gives it back
//
// `take` waits in the job pool's queue, oldest first, for as long as it takes (up to --timeout seconds
// where given), saying once on stderr, as <caller> (run.sh by default), what it waits on and its place.
// The owner is the run.sh job that runs the suite, or with-lock.sh light, which execs into its command:
// its token is released when the suite exits, and lapses at the broker's next command where that
// owner exits first (a run.sh killed mid-run).
//
// Exit codes: 0 granted, released, or the lever is off (nothing printed); 2 usage; 4 the lease store is
// unreadable; 75 gave up at --timeout; 1 the broker failed otherwise. run.sh runs the suite without a
// token on any failure.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { EXIT_GAVE_UP, EXIT_OK, EXIT_REFUSED, EXIT_UNREADABLE, LeaseStoreError, acquire, capacities, ledgerStarts, poolOf, release } from './leases.mjs';
import { JOB_TOKENS_KEY, jobTokensOn } from './machine.mjs';
import { tilde } from './logins.mjs';
import * as TR from './test-runs.mjs';

// Each waiting try reads the process table, and a suite takes seconds, so once a second is enough.
const POLL_MS = 1000;
// A slot lease is held while its owner lives whatever its TTL, so this only dates it.
const TTL_S = 600;
const on = () => jobTokensOn(E.machineValue(JOB_TOKENS_KEY));

const USAGE = 'usage: job-token.mjs lever | take --pid <owner> --worktree <dir> [--timeout <s>] [--as <caller>] -- <suite> | release <id> --pid <owner>';
const pidOf = (v) => (/^\d+$/.test(v ?? '') && Number(v) > 0 ? Number(v) : null);

// with-lock.sh's light run waiting for its token has a run record (test-runs.mjs), as a wait for a
// slot has: queued once it waits, with its queue deadline from `report` (TR.gateReport), and closed as
// gave-up if it gives up.
function take(pid, worktree, suite, { timeout = Infinity, as = 'run.sh', report = null } = {}) {
  if (!on()) return EXIT_OK;
  const say = (s) => console.error(`${as}: ${s}`);
  const record = as === 'with-lock.sh';
  let waited = false;
  const t0 = Date.now();
  const endWait = () => { if (record && waited) TR.gaveUp({ cls: 'light', pid, secs: Math.round((Date.now() - t0) / 1000) }); };
  try {
    const p = poolOf('slot', 'job', capacities(E));
    const r = acquire({ kind: 'slot', key: 'job', units: 1, ttl: TTL_S, label: `job ${suite} in ${tilde(worktree)}`, pid, wait: timeout,
      queue: { worktree, cmd: suite, express: false } }, {
      env: E, mode: 'on', caps: () => capacities(E), poll: POLL_MS,
      onWait: (why, at) => {
        if (record && !waited) TR.queueWait({ cls: 'light', pool: 'job', pid, cmd: suite, worktree, report, startsOf: (pids) => ledgerStarts(pids, E.psRows) });
        waited = true;
        say(`${suite} waits for ${p.one} (${p.capacity} on this machine)${at ? `, position ${at.position} of ${at.waiting}` : ''}: ${why}`);
      },
    });
    if (r.lease) console.log(r.lease.id);
    // A wait that ends with no token is closed: the wrapper gives up, or waits for a light slot afresh.
    if (r.code !== EXIT_OK) endWait();
    // A timeout of 0 is one try, which the broker calls refused rather than given up.
    if (r.code === EXIT_GAVE_UP || r.code === EXIT_REFUSED) {
      say(`${suite} gave up waiting for ${p.one} after ${timeout}s`);
      return EXIT_GAVE_UP;
    }
    return r.code;
  } catch (e) {
    endWait();
    if (e instanceof LeaseStoreError) { say(`leases were unreadable (${e.message}), so ${suite} runs without a job token`); return EXIT_UNREADABLE; }
    say(`the lease broker failed (${e.message}), so ${suite} runs without a job token`);
    return 1;
  }
}

const usage = () => { console.error(USAGE); return 2; };
// What each subcommand runs, given its arguments, those before its `--`, the words after it and a reader
// of its options. -> exit code, or a promise of it
export const SUBCOMMANDS = {
  lever({ rest }) {
    if (rest.length) return usage();
    console.log(on() ? 'on' : 'off');
    return EXIT_OK;
  },
  take({ words, opt }) {
    const pid = pidOf(opt('pid')), worktree = opt('worktree');
    const t = opt('timeout'), as = opt('as') ?? undefined;
    const timeout = t == null ? Infinity : /^\d+$/.test(t) ? Number(t) : null;
    if (!pid || !worktree || words.length !== 1 || timeout == null || as === '') return usage();
    return as === 'with-lock.sh' ? TR.gateReport().then((report) => take(pid, worktree, words[0], { timeout, as, report })) : take(pid, worktree, words[0], { timeout, as });
  },
  release({ head, opt }) {
    const pid = pidOf(opt('pid')), id = head[0];
    if (!pid || !id || id.startsWith('--')) return usage();
    try { return release(id, pid, { env: E }).code; } catch (e) { console.error(`run.sh: job token ${id} was not released (${e.message}); it lapses when its owner exits`); return 1; }
  },
};

function cli(argv) {
  const [sub, ...rest] = argv;
  const at = rest.indexOf('--');
  const head = at < 0 ? rest : rest.slice(0, at);
  const opt = (n) => { const i = head.indexOf(`--${n}`); return i < 0 ? null : head[i + 1]; };
  return Object.hasOwn(SUBCOMMANDS, sub) ? SUBCOMMANDS[sub]({ rest, head, words: at < 0 ? [] : rest.slice(at + 1), opt }) : usage();
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (isMain) Promise.resolve(cli(process.argv.slice(2))).then((code) => process.exit(code));
