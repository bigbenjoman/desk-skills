// desk-q's restart on a newer installed release (desk-q.mjs interactive): on R, or by itself at the next
// idle moment, once the installed desk-q is seen to start (checkInstalled). One that does not leaves this
// desk-q running, saying why, and an idle moment does not try that release again; R does.
import { shortRelease } from './desk-q-model.mjs';
import {
  checkInstalled,
  restartInstalled,
} from './desk-q-run.mjs';
import {
  currentRelease,
  readInstalled,
} from './installed.mjs';

// The installed commit (else the installed folder's name) while ~/.claude/desk resolves to another
// release folder than `started`, else null.
export function newerRelease(started) {
  const now = started ? currentRelease() : null;
  return now && now !== started ? (readInstalled()?.commit ?? now) : null;
}

const couldNotRestart = (on, why) => `Could not restart on desk ${on ? shortRelease(on) : 'as installed'}: ${why ?? 'it did not start'}. This desk-q keeps running on the release it started on; R tries again.`;

// With desk installed at a newer release, the screen restarts on it once no key has been pressed for this long.
export const IDLE_RESTART_MS = 30_000;

// `busy()` while anything is open over the screen or still running from it; `state()` what the new desk-q
// opens on (takeResume), started with `args`, the command line this one started with; `leave(then)` leaves the screen, then runs `then`; `say(text)` puts it on the
// status line and draws; `done()` once the screen has closed. input() on every key or click, tick(newer)
// on every refresh, now(newer) on R, `newer` the installed release while it is not this one's.
// `failed` ({ on, why }) is a restart on `on` that passed its check and then crashed as its screen opened,
// handed back to this release's desk-q (restartInstalled): `note` says so, and an idle moment does not try `on` again.
export function restartControl({ clock, idleMs = IDLE_RESTART_MS, check = checkInstalled, args = [], restart = (s, on) => restartInstalled(args, s, on), failed = null, busy, state, leave, say, done }) {
  let lastInput = clock(), checking = false, wanted = false, failedOn = failed?.on ?? null;
  const idle = () => clock() - lastInput >= idleMs && !busy();
  // An idle moment's restart waits for the next one when a key came or something opened while the check
  // ran, unless R was pressed (`wanted`), which also takes over a check already running.
  function attempt(on, auto) {
    if (done()) return;
    if (!auto) { wanted = true; say(`Checking that desk ${shortRelease(on)} starts…`); }
    if (checking) return;
    checking = true;
    check(({ ok, why }) => {
      const asked = wanted;
      checking = wanted = false;
      if (done()) return;
      if (ok && (asked || idle())) return leave(() => restart(state(), on));
      if (ok) return;
      failedOn = on;
      say(couldNotRestart(on, why));
    });
  }
  return {
    note: failed ? couldNotRestart(failed.on, failed.why) : null,
    input: () => { lastInput = clock(); },
    tick: (newer) => { if (newer && newer !== failedOn && idle()) attempt(newer, true); },
    now: (newer) => attempt(newer, false),
  };
}
