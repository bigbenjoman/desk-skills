// Health's Restart Desk, on the server's side (desk-ui.mjs GET and POST /api/restart): whether the server
// may restart now, and launchd restarting it. It restarts com.desk-skills.ui and nothing else, so the
// workers, the supervisors and the pty daemon's terminals, which are other jobs' processes, keep running.
// Desk.app restarts itself once it sees this server go (desk/shell/app.mjs desk:restart).
import { spawn } from 'node:child_process';
import { mb } from './desk-ui-timing.mjs';

// How long launchd has to stop this server, once it said it would, before the restart counts as failed.
const GONE_MS = 10 * 1000;

// `launchctl kickstart -k <target>` -> { exit, said }, `exit` null where it did not run or was ended. In a
// process group of its own, as launchd ends the server's group with it: spawn's, as execFile takes no `detached`.
const kickstart = (target) => new Promise((resolve) => {
  const child = spawn('launchctl', ['kickstart', '-k', target], { detached: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000 });
  let said = '';
  for (const out of [child.stdout, child.stderr]) out.setEncoding('utf8').on('data', (text) => { said += text; });
  child.on('error', (e) => resolve({ exit: null, said: e.message }));
  child.on('close', (exit) => resolve({ exit, said: said.trim() }));
});

// `target` is the launchd job, `jobPid()` the pid it runs as, `rss()` this server's resident memory,
// `turns()` how many conversations have a turn running, and `settling()` whether the Inbox's settling
// list, a command no write request waits on, is running. `audit(argv, exit, more)` records each request.
//   state()        GET's body: { server_mb, turns, refused, failed }: `refused` why a restart would be
//                  refused now ({ code, message }) or null, `failed` why the last one asked for did not
//                  happen, or null
//   ask(loseTurns) null once accepted, from when no write starts, else [status, code, message]
//   run()          has launchd restart the server: called once the acceptance has been answered
//   began, ended   a write request's start and end; `closed()` is whether writes are refused
export function makeRestart({ target, jobPid, rss, turns, settling, audit, goneMs = GONE_MS }) {
  const writes = new Set();
  let asked = false, failed = null;
  const refusal = () => {
    if (asked) return [409, 'restarting', 'Desk is already restarting.'];
    if (writes.size || settling()) return [409, 'writing', 'Desk is still running a command. Try again once it has finished.'];
    if (jobPid() !== process.pid) return [409, 'job', "macOS isn't running Desk's server as its own job, so Desk can't restart it. Run ./install.sh in desk-skills, then try again."];
    return null;
  };
  const fail = (why) => { asked = false; failed = why; };
  return {
    began: (req) => writes.add(req),
    ended: (req) => writes.delete(req),
    closed: () => asked,
    state() {
      const no = refusal();
      return { server_mb: mb(rss()), turns: turns(), refused: no && { code: no[1], message: no[2] }, failed };
    },
    ask(loseTurns) {
      const n = turns();
      const no = refusal() ?? (n && !loseTurns ? [409, 'turn', `${n === 1 ? 'A conversation has' : `${n} conversations have`} a turn running, which a restart would lose.`] : null);
      audit(['launchctl', 'kickstart', '-k', target], no ? null : 'started', no ? { refused: no[1] } : { turns_lost: n });
      if (no) return no;
      asked = true;
      failed = null;
      return null;
    },
    async run() {
      const { exit, said } = await kickstart(target);
      if (exit !== 0) {
        audit(['launchctl', 'kickstart', '-k', target], exit);
        fail(`macOS didn't restart Desk's server${said ? `: ${said}` : '.'}`);
        return;
      }
      setTimeout(() => fail("macOS didn't stop Desk's server, so it's still the same one."), goneMs).unref();
    },
  };
}
