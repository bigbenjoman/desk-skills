// The baseline checks as a pass runs them: the reads and writes pass/batch-base.mjs decideBaseline asks
// for, made in the base worktree. The decision itself, and what each action means, is there.
import { unlinkSync } from 'node:fs';
import * as E from '../desk-env.mjs';
import * as BL from '../baseline.mjs';
import { releaseLint, reserveForLint } from '../mem-lease.mjs';
import { LEASE_ENV } from '../preview-slot.mjs';
import { changesIn } from '../test-scope.mjs';
import { decideBaseline } from './batch-base.mjs';
import { runSteps } from './run-phase.mjs';

// The seconds a baseline's lint waits for memory: the pass waits with it, and other batches' passes may
// wait on this one, so only briefly.
const LINT_WAIT_S = 30;

const items = (id) => { const v = E.configValues(id); return v && !E.isNone(v) ? v.map(E.parseCommandItem) : []; };

// Records the baseline of `base` in its worktree `path`. `bin` and `stateDir` are the pass's, `repo` its
// GitHub repo, `cap` the worker cap and `weight` the GB a worker of this repo reserves (borrow.mjs
// workerWeight), `sh` its command runner, `line(text)` adds to the batch base's report, and `handlers` and
// `report` are the phase's shared ones.
export function runBaseline({ path, base, stateDir, bin, repo, dry, cap, weight, sh, line, handlers, report }) {
  let lintMem = null;
  const git = (...args) => sh('git', ['-C', path, ...args], { tolerant: true });
  const run = (lock, { dir, cmd }) => BL.runItem({ bin, root: path, dir, cmd, lock, prefix: E.commandPrefix() });
  runSteps({
    name: 'baseline checks',
    snapshot: () => {
      let checks = null;
      let checksError = null;
      let related = [];
      try {
        related = items('related-lint-cmd');
        checks = { typecheck: items('typecheck-cmd'), lint: items('lint-cmd') };
      } catch (e) { checksError = e.message; }
      let install = [];
      try { install = items('install-cmd'); } catch { /* read as none */ }
      return { base, path, prior: BL.readBaseline(stateDir), checks, checksError, related, install, dry };
    },
    decide: decideBaseline,
    handlers: {
      ...handlers,
      heads: () => ({ head: git('rev-parse', 'HEAD'), origin: git('rev-parse', `origin/${base}`) }),
      'base-line': (a) => { line(a.line); },
      'drop-baseline': () => { try { unlinkSync(BL.baselineFile(stateDir)); } catch { /* none recorded */ } },
      dirty: () => !!git('status', '--porcelain'),
      install: (a) => run('install', a.item).code,
      // An install or a lint fixer can write to the base worktree, and the next sync refuses a dirty one.
      restore: () => {
        if (!git('status', '--porcelain')) return false;
        git('checkout', '-q', '--', '.');
        git('clean', '-fdq');
        return true;
      },
      changes: (a) => changesIn(path, a.from, a.to),
      'lint-memory': () => {
        const r = reserveForLint({ env: LEASE_ENV, cap, weight, label: `${repo} baseline lint on ${base}`,
          wait: Number(process.env.AUTOPILOT_LINT_WAIT_S ?? LINT_WAIT_S), say: (l) => line(`baseline: ${l}`) });
        lintMem = r.id ?? null;
        return { refused: r.refused ?? null };
      },
      'lint-memory-back': () => releaseLint({ env: LEASE_ENV, id: lintMem }),
      'defer-baseline': (a) => BL.deferBaseline({ stateDir, sha: a.sha, why: a.why }),
      record: (a) => BL.recordBaseline({ stateDir, root: path, base, sha: a.sha, items: a.checks, lint: a.lint, run: ({ name, ...it }) => run(E.lockFor(BL.CHECKS[name]), it) }),
    },
    report,
  });
}
