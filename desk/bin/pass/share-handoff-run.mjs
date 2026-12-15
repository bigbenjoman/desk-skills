// The default login past its switch share (config §3b "Switch to the fallback login at %", under 100)
// while workers still run on it: new sessions already start on the fallback (fallback-login.mjs), and
// each worker running on the default is sent the mid-stage handoff signal, as at the context threshold
// (hooks/desk-handoff.py), so it writes its own handoff while the default still has usage, and its next
// session starts on the fallback from that briefing. Once per session (`share_handoff`). A worker paused
// at a limit is moved by the usage-limit step instead, and a fix try never hands off.
import { handoffSignalPath } from '../handoff.mjs';
import {
  say,
  set,
} from './shared.mjs';
import {
  mkdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';

// Snapshot:
//   tickets    the queue's tickets, by key
//   share      { pct, why, def, fallback } while new sessions start on the fallback because the default
//              is past the switch share short of its limit, else null; `def` and `fallback` are names
//   onDefault  (t) -> whether running ticket t's session runs locally on the default login
// Actions, beside `set` and `report`:
//   handoff-signal {key, session, why}  -> true once written
export function* decideShareHandoff(s) {
  if (!s.share || !(s.share.pct < 100)) return;
  for (const t of Object.values(s.tickets)) {
    if (t.state !== 'running' || !t.session_id || t.usage_paused || (t.fix && !t.fix.finished)) continue;
    if (t.share_handoff === t.session_id || !s.onDefault(t)) continue;
    const why = `default login ${s.share.def} is ${s.share.why}`;
    if (!(yield { type: 'handoff-signal', key: t.key, session: t.session_id, why })) continue;
    yield set(t.key, `share_handoff=${t.session_id}`);
    yield say(t.key, 'advanced', `${t.key}: ${why}: its worker is told to hand off at its next step, so its next session starts on fallback login ${s.share.fallback} from its own briefing`);
  }
}

// Writes the signal the handoff hook reads: { session, why, at }.
export function writeHandoffSignal(stateDir, { key, session, why, at = new Date().toISOString() }) {
  const path = handoffSignalPath(stateDir, key);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ session, why, at })}\n`);
  return path;
}

// The snapshot's `share` from the pass's login reads: the default login `def` and fallback login
// `fallback`, whether new sessions start on the fallback (`on`), the default's defaultFull reading
// (`full`) and the switch share `pct`. Null unless the switch share put new sessions on the fallback.
export function shareOf({ def, fallback, on, full, pct }) {
  const name = (l) => (l.configDir ? l.name : 'default');
  return fallback && on && full?.share ? { pct, why: full.why, def: name(def), fallback: name(fallback) } : null;
}

// The step runSteps (run-phase.mjs) runs. `queue()` reads the queue as it stands; `logins` are
// shareOf's, and `onDefault` the snapshot's; `handlers` and `report` the pass's.
export function shareHandoffStep({ queue, logins, onDefault, stateDir, dry, handlers, report }) {
  const share = shareOf(logins);
  return {
    name: 'switch share handoffs',
    snapshot: () => ({ tickets: queue().tickets, share, onDefault }),
    decide: decideShareHandoff,
    handlers: {
      ...handlers,
      'handoff-signal': (a) => {
        if (dry) { report.advanced.push(`${a.key}: would be told to hand off, as ${a.why} (dry run)`); return false; }
        try { writeHandoffSignal(stateDir, a); return true; } catch (e) {
          report.failed.push(`${a.key}: not told to hand off, as ${a.why}: its signal could not be written (${e.message})`);
          return false;
        }
      },
    },
    report,
  };
}
