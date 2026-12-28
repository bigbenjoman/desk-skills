// The two halves of tests/compare_pass.sh, which runs one shell suite against two trees and lists
// every difference in what pass.mjs did.
//
//   node compare_pass.mjs record <node args...>
//     What the `node` shim runs in place of the real node when its argv names pass.mjs: runs the real
//     node ($PASS_CMP_NODE) with the same arguments, passing its stdin, stdout, stderr and exit status
//     through unchanged, then saves run <n>.json in $PASS_CMP_OUT: when the run started and ended, the exit
//     status, stdout and stderr as they arrived, the queue at $DESK_QUEUE and the archive beside it,
//     and how many lines the suite had printed to $PASS_CMP_SUITE_LOG when the run started. Before the
//     run, it holds each usage probe start stamp under the age a pass probes again at (holdProbeStamps).
//
//   node compare_pass.mjs diff [--base-cached[=<suite>,...]] <base records> <head records> <tree>...
//     Lists, per suite and run, every queue field and output line that differs once ids and paths
//     that change between runs (each <tree> the runs saw included) are normalized and times are
//     matched across the trees; and every run that only one tree recorded, or that crashed on only
//     one, as not compared. Exit 0 when nothing differs, 1 on a difference, 2 when anything was not
//     compared. --base-cached: the base was recorded by an earlier comparison, so hours or days
//     before the head; =<suite>,... names the only suites whose base records were.
//
//     --json=<file>: also write the differences there, each as the lines printed for it, keyed by its
//     suite and run, for suites and settle.
//
//   node compare_pass.mjs clean <records> [<suite>...]
//     Exit 0 when no pass in one tree's records (of those suites only) crashed, 1 naming one that did.
//
//   node compare_pass.mjs suites <diff json>
//     The suites that diff --json listed a difference in, one a line: the ones compare_pass.sh replays again.
//
//   node compare_pass.mjs settle <first diff json> <second diff json>
//     The first replay's differences, against those of a second replay of the suites they were in:
//     what both list fails, what one only lists is printed as flaked.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { constants } from 'node:os';
import { join, resolve } from 'node:path';
import { lock, unlock } from '../desk/bin/dir-lock.mjs';
import { flattenQueue } from '../desk/bin/queue-fields.mjs';

const [mode, ...args] = process.argv.slice(2);

const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const lineCount = (f) => { try { return readFileSync(f, 'utf8').split('\n').length - 1; } catch { return 0; } };

// Run numbers are taken under a directory lock, so two passes a suite starts together get one each.
function nextRun(dir) {
  const held = join(dir, '.lock');
  lock(held);
  try {
    const f = join(dir, '.next');
    const n = Number(existsSync(f) ? readFileSync(f, 'utf8') : 0) + 1;
    writeFileSync(f, String(n));
    return n;
  } finally { unlock(held); }
}

// A pass with no usage reading probes for one only when its login's last probe started over
// PROBE_EVERY_MS ago (usage-probe.mjs noReadingProbeDue), so which of a suite's passes probe depends on
// how fast the machine runs the suite, and the two trees, run side by side, cross that line at
// different runs. Each pass starts with every probe start stamp held under that age, past the minute a
// pass joins another's probe for, so no run's probe depends on the machine's speed. Only a suite's own
// usage dir is held: one that is the machine's ($PASS_CMP_LIVE_USAGE, or unnamed) is left as it is. A
// tree without usage-probe.mjs has no probe to hold.
async function holdProbeStamps() {
  const live = process.env.PASS_CMP_LIVE_USAGE;
  const probeMod = new URL('../desk/bin/usage-probe.mjs', import.meta.url);
  if (!live || !existsSync(probeMod)) return;
  const m = await import(probeMod.href);
  const { PROBE_EVERY_MS, PROBE_GAP_MS, usageDir } = m, dir = usageDir();
  if (resolve(dir) === resolve(live)) return;
  const held = Date.now() - (PROBE_EVERY_MS - PROBE_GAP_MS);
  let names = [];
  try { names = readdirSync(dir).filter((f) => /^probe.*\.at$/.test(f)); } catch { return; }
  for (const f of names) {
    try { const at = Number(readFileSync(join(dir, f), 'utf8')); if (at > 0 && at < held) writeFileSync(join(dir, f), String(held)); } catch { /* left as it is */ }
  }
}

async function record(argv) {
  await holdProbeStamps();
  const dir = process.env.PASS_CMP_OUT;
  mkdirSync(dir, { recursive: true });
  const run = nextRun(dir);
  const started = Date.now();
  const atLine = lineCount(process.env.PASS_CMP_SUITE_LOG);
  const chunks = [];
  const child = spawn(process.env.PASS_CMP_NODE, argv, { stdio: ['inherit', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { chunks.push(d); process.stdout.write(d); });
  child.stderr.on('data', (d) => { chunks.push(d); process.stderr.write(d); });
  child.on('error', (e) => { chunks.push(Buffer.from(`compare_pass: could not start node: ${e.message}\n`)); });
  // A suite that stops its pass stops the pass, not just this wrapper.
  for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => child.kill(s));
  child.on('close', (code, signal) => {
    const q = process.env.DESK_QUEUE;
    writeFileSync(join(dir, `${run}.json`), JSON.stringify({
      run, started, ended: Date.now(), at_line: atLine, exit: code, signal, out: Buffer.concat(chunks).toString('utf8'),
      queue: q ? readJson(q) : null, archive: q ? readJson(q.replace(/\.json$/, '') + '.archive.json') : null,
    }));
    // The pass died by a signal: die by it too, so the suite sees the status it would without the shim.
    // A signal node ignores still ends it with the shell's status for that signal.
    process.exitCode = signal ? 128 + (constants.signals[signal] || 0) : code ?? 1;
    if (signal) { process.removeAllListeners(signal); process.kill(process.pid, signal); }
  });
}

// --- diff ---

// An ISO time, a time to the minute in UTC as the pass prints one, or epoch seconds or milliseconds
// (with a fraction where it is a file's mtimeMs, as a usage reading's is);
// or an elapsed time as worker-cost.mjs wallTime ("0m 01s", "2h 05m") or gate.mjs prints one
// ("2h 5m", "15d 12h", or under an hour a bare "4m"), the pass's word form ("red for 487 minutes"),
// or an age in seconds alone ("started 154s ago", usage-probe.mjs), which two runs a second apart
// print differently.
const TIME = /\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)?|\b\d{4}-\d\d-\d\d \d\d:\d\d UTC\b|\b1\d{9}(?:\d{3}(?:\.\d+)?)?\b|\b\d+d \d\d?h\b|\b\d+h \d\d?m\b|\b\d+m \d\ds\b|\b\d+m\b(?! \d)|\b\d+ minutes?\b|\b\d+s(?= ago\b)/g;
const SPAN = /^(\d+)([dhm]) (\d\d?)([hms])$/;
// gate.mjs since's span under an hour, or the pass's word form: whole minutes alone ("0m", "59m", "487 minutes").
const MINUTES = /^(\d+)(?:m| minutes?)$/;
const SECONDS = /^(\d+)s$/;
const isSpan = (t) => SPAN.test(t) || MINUTES.test(t) || SECONDS.test(t);
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
// A scratch dir a run made: in a suite's own temporary directory under tests/run.sh's run dir
// (desk-test.XXXXXX/tmp.<i>, or s.<i> resolved), wherever that run dir is, or else under the system's
// or the $TMPDIR the comparison ran with, as given or resolved. A TMPDIR ending in a slash, as a
// Mac's does, puts a // before the scratch dir's name.
// The pass hides a path's part that may be a key as …, two hidden parts together as one (pass/key-scan.mjs
// shownPath), and the letters mktemp drew decide whether a scratch dir's name reads as a key, so either form
// is the same dir. A part of lower-case letters is always shown.
const SCRATCH = String.raw`(?:\/+(?:(?:tmp\.)?[A-Za-z0-9._-]*[A-Za-z0-9]{6,}|…)|(?<=…))`;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const tmpdirs = (() => {
  const t = (process.env.TMPDIR || '').replace(/\/+$/, '');
  if (!t) return [];
  let real = t; try { real = realpathSync(t); } catch { /* as given */ }
  return [...new Set([t, real])].sort((a, b) => b.length - a.length)
    .map((d) => d.split('/').slice(1).map((p) => (/^[a-z._-]{1,40}$/.test(p) ? `\\/${escapeRe(p)}` : `(?:\\/(?:${escapeRe(p)}|…)|(?<=…))`)).join(''));
})();
const TMP = new RegExp(String.raw`(?:` + tmpdirs.map((d) => `${d}|`).join('')
  + String.raw`(?:\/[^/\s"']+)*\/(?:desk-test\.[A-Za-z0-9]{6}|…)\/(?:tmp|s)\.\d+|(?:\/private)?(?:\/var\/folders\/[^/\s"']+\/[^/\s"']+\/T|\/tmp))` + SCRATCH, 'g');
// The machine's memory as the pass read it, a process id or process group's, and a repo slug hashed from its scratch path.
const MEM = /\b((?:vmmem|avail|rss)=)[0-9.]+[KMGT]?i?B?|\b[0-9.]+[KMGT]i?B?(?= available\b)/g;
const PID = /\b(pid:? |"pid":\s*|process group )\d+/g;
const SLUG = /\b(local__[\w.-]*?)-[0-9a-f]{8}\b/g;
// A port the pass took from what was free on the machine when it ran ("port=47704", "port 47704"),
// named per run as a SHA is (renamer), cut short by the pass or not.
const PORT = /\b(port[= ]|localhost:|127\.0\.0\.1:)(\d{2,5}\b(?!…)|\d{1,5}(?=…))/g;
// The end a suite run's own session ids share (tests/pass_setup.sh SID_SUFFIX), drawn afresh each run.
const SID = /passsetup[A-Za-z0-9]{6}\b/g;
// git words one refused fetch differently, depending on which side of the connection reports it first.
const UPLOAD_PACK = /\bfatal: (?:remote error: |git )?upload-pack: /g;
// A stack frame or error header in a script of the tree ("<TREE>/desk/bin/pass.mjs:4909:40"): a head
// that only moved lines in that script prints another line number for the same frame, so the line
// and column are masked, and the script's path and the text around it are still compared.
const FRAME = /(<TREE>[^\s:()'"]*\.[cm]?[jt]s):\d+(?::\d+)?\b/g;

// Two runs of the same tree differ in their scratch paths and in the ids they make up, so each is
// replaced by a placeholder. Times are matched across the trees instead (sameTime).
function normalizer(roots) {
  const reps = [...new Set(roots.flatMap((r) => { try { return [r, realpathSync(r)]; } catch { return [r]; } }))]
    .sort((a, b) => b.length - a.length);
  return (s) => {
    for (const r of reps) s = s.split(r).join('<TREE>');
    return s
      .replace(FRAME, '$1:<LINE>')
      .replace(UUID, '<UUID>')
      .replace(TMP, '<TMP>')
      .replace(MEM, (_, key) => `${key || ''}<MEM>`)
      .replace(PID, '$1<PID>')
      .replace(SLUG, '$1-<HASH>')
      .replace(SID, '<SID>')
      .replace(UPLOAD_PACK, 'fatal: upload-pack: ');
  };
}

// Each tree makes its own commits, whose SHAs differ with the second they were made in, so a SHA,
// whole or abbreviated, is not compared by its value: text matches with each SHA in it as <SHA>
// (tokens), and the SHAs of matched text must then stand one for one across the run (pairer): the
// same commit at the same step reads alike, and one commit where the other tree has two differs.
// Per run, not per suite: two commits a tree made in the same second can share a SHA there and not on
// the other tree, which would put every later run out of step.
// A SHA needs a letter and a digit, as a number or a word has not both, except at the lengths the
// pass abbreviates to (9 and 12) and a whole one: one in about 70 nine-character abbreviations is all
// digits, and no time the pass prints has 9, 12 or 40 digits.
// The id the pass hashes from its own start time into an evidence fix's key (`evidence-fix-<id>`,
// `fix-<id>.md`) is treated the same way, digits or not: each tree's pass started at a different time.
// So is a lease id (`L-<id>`, ten random hex characters): about one in 110 is all digits. So is the
// red spell a base repair's key ends in (`base-red-<branch>-<YYYYMMDDHHMMSS>`, desk-env.mjs baseRedKey),
// as test_pass_fixes.sh keys it from a time it works out from the clock.
// So is a whole digest (`sha256:<64 hex>`): a park's git config digest (codex-publish.mjs
// gitConfigDigest) covers the config files' scratch paths, which differ on each tree.
// Ports are treated the same way: two runs take different free ports, but two tickets given one port
// on one tree and two on the other still differ. A port a stale lease held was picked by an earlier
// pass, from what was free on the machine then, so whether it is one of this run's ports differs
// between replays: those ports stand one for one among themselves only (STALE_LEASE).
// Text the pass cut short ("…") is cut at a different place on each tree, so a SHA or port in it can be
// whole on one and cut, or gone, on the other. Only the SHAs and ports before the word the cut falls
// in and after the "…" are paired (sameCut): one cut short, or past the cut on one tree only, pairs
// with nothing, so the values after it stay in step whichever tree cut.
// What is shown of a difference names each tree's SHAs and ports by the order they first appear in
// (renamer), and within text the pass cut short, by that text alone (<SHA?1>). A stale lease's port is
// named among stale-lease ports only (<LEASE1>), so one port where the other tree had two shows.
const SHA = /\b(?:(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}|(?<=\bsha256:)[0-9a-f]{64}|[0-9a-f]{40}|[0-9a-f]{12}|[0-9a-f]{9}|(?<=\bfix-)[0-9a-f]{8}|(?<=\bL-)[0-9a-f]{10}|(?<=\bbase-red-[A-Za-z0-9._-]*-)\d{14})\b(?!…)|\b[0-9a-f]{1,40}(?=…)/g;
function namer(tag) {
  const seen = new Map();
  return {
    seen,
    name: (x) => { if (!seen.has(x)) seen.set(x, `<${tag}${seen.size + 1}>`); return seen.get(x); },
    find(x, isCut) {
      if (seen.has(x) || !isCut) return seen.get(x);
      const starts = [...seen.keys()].filter((k) => k.startsWith(x));
      return starts.length === 1 ? seen.get(starts[0]) : undefined;
    },
  };
}
function renamer() {
  const sha = namer('SHA'), port = namer('PORT'), lease = namer('LEASE');
  // A stale lease's port is named apart from the run's own ports, as it is paired (pairer).
  const ports = (all, at) => (isStale(all, at) ? lease : port);
  const rename = (s) => {
    // Ports first, so a port cut short is not taken for a SHA.
    if (!s.includes('…')) return s.replace(PORT, (_, pre, p, at, all) => pre + ports(all, at).name(p)).replace(SHA, (x) => sha.name(x));
    const own = (tag) => { const m = new Map(); return (x) => { if (!m.has(x)) m.set(x, `<${tag}?${m.size + 1}>`); return m.get(x); }; };
    const ownSha = own('SHA'), ownPort = own('PORT'), ownLease = own('LEASE');
    const isCut = (all, at, x) => all[at + x.length] === '…';
    return s.replace(PORT, (m, pre, p, at, all) => pre + (ports(all, at).find(p, isCut(all, at, m)) ?? (isStale(all, at) ? ownLease : ownPort)(p)))
      .replace(SHA, (x, at, all) => sha.find(x, isCut(all, at, x)) ?? ownSha(x));
  };
  rename.seen = { SHA: sha.seen, PORT: port.seen };
  return rename;
}

// The text before the port a pass names in dropping a stale lease (port-lease.mjs pickPort).
const STALE_LEASE = /\bdropped the stale lease on $/;
// Whether the port PORT matched at `at` in `all` is one a stale lease held.
const isStale = (all, at) => STALE_LEASE.test(all.slice(0, at));
// A normalized string with each port and SHA in it as <PORT> or <SHA>, and those values in order,
// each marked when the pass cut it short, and when a stale lease held it. Ports first, so a port cut
// short is not taken for a SHA.
function tokens(s) {
  const found = [];
  const mark = (tag, v, cut, stale = false) => { found.push({ tag, v, cut, stale }); return `\u0001${found.length - 1}\u0002`; };
  const marked = s.replace(PORT, (m, pre, p, at, all) => pre + mark('PORT', p, all[at + m.length] === '…', isStale(all, at)))
    .replace(SHA, (x, at, all) => mark('SHA', x, all[at + x.length] === '…'));
  const vals = [];
  const key = marked.replace(/\u0001(\d+)\u0002/g, (_, i) => { vals.push(found[i]); return `<${found[i].tag}>`; });
  return { key, vals };
}

// The SHAs and ports of matched text, paired base to head across one run: each value stands for one
// value on the other tree, both ways. A pair of texts whose values break that differs. A stale lease's
// port is paired apart from the run's own ports.
function pairer() {
  let fwd = new Map(), back = new Map();
  const id = (v) => `${v.tag}${v.stale ? ' stale' : ''} ${v.v}`;
  return {
    seed(tag, a, b) { fwd.set(`${tag} ${a}`, `${tag} ${b}`); back.set(`${tag} ${b}`, `${tag} ${a}`); },
    // x and y match, and pairs says which of x's values stands where each of y's does.
    check(x, y, pairs) {
      const f = new Map(fwd), bk = new Map(back);
      for (const [i, j] of pairs) {
        const a = x.vals[i], b = y.vals[j];
        if (a.cut || b.cut) continue;
        const ka = id(a), kb = id(b);
        if ((f.get(ka) ?? kb) !== kb || (bk.get(kb) ?? ka) !== ka) return false;
        f.set(ka, kb); bk.set(kb, ka);
      }
      fwd = f; back = bk;
      return true;
    },
  };
}

// A normalized string split into its shape, each time in it as <TIME>, and those times.
const SLACK = 15_000;
// An elapsed wall time reads as its length in ms, which is matched as a time is, within the slack.
const UNIT = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000 };
const spanMs = (m) => Number(m[1]) * UNIT[m[2]] + Number(m[3]) * UNIT[m[4]];
const ms = (t) => { if (t.endsWith(JITTERED)) t = t.slice(0, -JITTERED.length); const m = SPAN.exec(t), mm = MINUTES.exec(t), ss = SECONDS.exec(t); return m ? spanMs(m) : mm ? Number(mm[1]) * UNIT.m : ss ? Number(ss[1]) * UNIT.s : /^\d+(?:\.\d+)?$/.test(t) ? Number(t) * (t.length === 10 ? 1000 : 1) : Date.parse(t.replace(/ (\d\d:\d\d) UTC$/, 'T$1Z')); };
// A time printed to the minute is up to a minute short of the time it stands for, as an elapsed time
// is up to one of its smaller unit short: a minute for "2h 05m", an hour for "15d 12h".
const slack = (t) => { if (t.endsWith(JITTERED)) return SLACK + HOLD_JITTER_MS; const m = SPAN.exec(t); return SLACK + (/ UTC$/.test(t) || MINUTES.test(t) ? 60_000 : m ? UNIT[m[4]] : 0); };
// The end of a GitHub budget hold the pass prints ("GitHub reads are held for the budget until <time>")
// is the refusal's reset, or the next :05 past the hour, plus a random share of up to a minute
// (gh-budget.mjs REFUSAL_JITTER_MS), or an empty bucket's reset plus a share of up to two minutes hashed
// from the reading process's parent pid (HOLD_JITTER_MS), so two replays of one pass print it up to two
// minutes apart. Such a time is marked (JITTERED) and matched within that much more slack. The value is
// gh-budget.mjs's, kept here as this script is copied into scratch repos without it
// (test_compare_pass.sh checks the two agree).
const HOLD_JITTER_MS = 120_000;
const HELD_UNTIL = /\bheld (?:for the budget )?until $/;
const JITTERED = '~jitter';
function timed(text) {
  const times = [];
  return { text, times, shape: text.replace(TIME, (t, at, all) => { times.push(HELD_UNTIL.test(all.slice(Math.max(0, at - 40), at)) ? t + JITTERED : t); return '<TIME>'; }) };
}
// A normalized queue value or output line: as shown (text, and shape with its times as <TIME>, its
// SHAs and ports named by rn), and as matched (cmp, with its times, SHAs and ports as tags, and times
// and vals, those taken out).
function item(s, rn) {
  const t = tokens(s), shown = timed(rn(s)), k = timed(t.key);
  return { text: shown.text, shape: shown.shape, cmp: k.shape, times: k.times, vals: t.vals };
}

// When a tree's runs of one suite started and ended, to find the run a time was made in or worked out for.
function clock(recs) {
  const starts = [...recs.values()].filter((r) => Number.isFinite(r.started)).map((r) => [r.started, r.run])
    .sort((a, b) => a[0] - b[0]);
  const end = (n) => recs.get(n)?.ended;
  return {
    start: (n) => recs.get(n)?.started,
    // How long run n took, start to end; NaN where it is not known.
    took: (n) => (recs.get(n)?.ended ?? NaN) - (recs.get(n)?.started ?? NaN),
    // Where t falls among the runs: `in n` while run n ran, `before n` after run n - 1 ended and before
    // run n started, the time the suite spends between two passes.
    slots(t) {
      const out = new Set();
      for (const [s, n] of starts) {
        const e = end(n), pe = end(n - 1);
        if (Number.isFinite(e) && s <= t && t <= e) out.add(`in ${n}`);
        if (Number.isFinite(pe) && pe < t && t < s) out.add(`before ${n}`);
      }
      return out;
    },
    // The runs that started around t: the last to start before it, and its neighbours.
    around(t) {
      let lo = 0, hi = starts.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (starts[mid][0] <= t + SLACK) lo = mid + 1; else hi = mid; }
      return starts.slice(Math.max(0, lo - 3), lo + 1).map(([, n]) => n);
    },
  };
}

// Two times match when they are the same, a few seconds apart, made in the same run or the same gap
// between two runs on each tree, or the same offset from the start of one run on each tree: a time a
// run made, or one its suite worked out just before it, sits there however far apart the two trees ran
// and however much longer one tree's run took to reach it. A time worked out differently (an hour on,
// not two) does not. Where the base was cached, any gap between the trees can make two such times a
// few seconds apart, so there only an elapsed time matches by its length.
let baseCached = false;
function sameTime(a, b, run, cb, ch) {
  if (a === b) return true;
  const ta = ms(a), tb = ms(b);
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return false;
  const within = Math.max(slack(a), slack(b));
  if (Math.abs(ta - tb) <= within && (!baseCached || (isSpan(a) && isSpan(b)))) return true;
  const slotsH = ch.slots(tb);
  for (const s of cb.slots(ta)) if (slotsH.has(s) && Number(s.split(' ')[1]) <= run) return true;
  for (const j of new Set([run, ...cb.around(ta), ...ch.around(tb)])) {
    if (j > run) continue;
    // A run that took longer on one tree reached a time it worked out from now up to that much later
    // into the run, as a pass slowed by a loaded machine does: its offset is matched within that too.
    const sb = cb.start(j), sh = ch.start(j), lag = Math.abs(cb.took(j) - ch.took(j));
    if (sb != null && sh != null && Math.abs((ta - sb) - (tb - sh)) <= within + (Number.isFinite(lag) ? lag : 0)) return true;
  }
  return false;
}
const count = (s) => s.split('<TIME>').length - 1;
const valCount = (s) => (s.match(/<(?:SHA|PORT)>/g) || []).length;
// Text the pass cuts at a length ends there with "…", perhaps with more after it. As a path, port or
// SHA before the cut is longer on one tree than the other, the two cut at different places: they match
// when the shorter head starts the other side and both end alike. The word the cut fell in is checked
// up to the first digit, path or placeholder in it, or a run of hex letters it ends in, which may be a
// SHA, port or path the cut left part of: that part must start the other side's word there.
// Two that match give the pairs of their SHAs and ports to hold one for one (pairer): those before the
// word the cut falls in, and those after the "…". Two that do not give null.
const cutWord = (w) => w.replace(/[\d/<].*$/, '').replace(/[a-f]*$/i, '');
function sameCut(x, y, eqTime) {
  const parts = (v) => {
    const i = v.cmp.indexOf('…');
    if (i < 0) return null;
    const before = v.cmp.slice(0, i), word = /\S*$/.exec(before)[0];
    return { head: before.slice(0, before.length - word.length), word, tail: v.cmp.slice(i + 1) };
  };
  let px = parts(x), py = parts(y), swapped = false;
  if (!px && !py) return null;
  if (!px || (py && py.head.length < px.head.length)) { [x, y] = [y, x]; [px, py] = [py, px]; swapped = true; }
  const { head, tail } = px;
  // A cut in the first word leaves nothing to compare, which would match anything.
  if (!/\w/.test(head)) return null;
  const ok = py ? py.head.startsWith(head) && py.tail === tail
    : y.cmp.length >= head.length + tail.length && y.cmp.startsWith(head) && y.cmp.endsWith(tail);
  if (!ok) return null;
  const fx = cutWord(px.word);
  if (py && py.head.length === head.length) {
    const fy = cutWord(py.word);
    if (!fx.startsWith(fy) && !fy.startsWith(fx)) return null;
  } else if (!/^\S*/.exec(y.cmp.slice(head.length))[0].startsWith(fx)) return null;
  const nh = count(head), nt = count(tail);
  const timesOk = x.times.slice(0, nh).every((t, i) => eqTime(t, y.times[i]))
    && x.times.slice(x.times.length - nt).every((t, i) => eqTime(t, y.times[y.times.length - nt + i]));
  if (!timesOk) return null;
  const pairs = [];
  for (let i = 0; i < valCount(head); i++) pairs.push([i, i]);
  for (let i = 1; i <= valCount(tail); i++) pairs.push([x.vals.length - i, y.vals.length - i]);
  return swapped ? pairs.map(([a, b]) => [b, a]) : pairs;
}
// Whether x and y match: null if not, else the pairs of their SHAs and ports to hold one for one.
const same = (x, y, run, cb, ch) => {
  const eqTime = (a, b) => sameTime(a, b, run, cb, ch);
  if (x.cmp === y.cmp) return x.times.every((t, i) => eqTime(t, y.times[i])) ? x.vals.map((_, i) => [i, i]) : null;
  return sameCut(x, y, eqTime);
};
// A value or line is shown by its shape, unless only its times differ from the other side's: then
// with its times, so both values show.
const show = (x, others) => (others.some((y) => y.shape === x.shape) ? x.text : x.shape);

// "T-1 state" for a ticket's field, "archive T-1 state" in the archive, "queue <path>" otherwise.
// Each key is normalized and its SHAs named (rn) in the order the queue holds them, so a ticket keyed
// by an id one tree made up is the same ticket on both, and sorting the paths later cannot reorder
// the names. A process id a record keeps (a `pid` field) differs between runs as a printed one does,
// and a port (a `port` field) is compared as a printed one is (tokens, pairer). A queue stamp, which says when
// the pass last wrote a ticket or started its worker, lands wherever the load of the machine put that
// write in its run, so it is compared as set or not, and by its type: <STAMP:string> when it holds a
// string. The memory a held pass read (pass.hold.numbers.availGB) is the machine's, as a printed
// avail= is, so it is compared as <MEM>. How long a test-lock holder had held it (the hold's `heldS`,
// each holder's under holders and under numbers.queues) is a stamp as well: its age when the pass read
// it, which the load of the machine moves.
const STAMP = /(?:^|[ .])(?:updated_at|spawned_at|last_start|cloud\.started|heldS)$/;
const flatten = (rec, norm, rn) => flattenQueue(rec, {
  key: (k) => rn(norm(k)),
  leaf: (v, path) => (Number.isInteger(v) && /(?:^|\.)pid$/.test(path) ? '<PID>'
    : typeof v === 'number' && /(?:^|[ .])availGB$/.test(path) ? '<MEM>'
    : Number.isInteger(v) && /(?:^|[ .])port$/.test(path) ? `port ${v}`
      : v != null && STAMP.test(path) ? `<STAMP:${typeof v}>` : norm(JSON.stringify(v))),
});

const crashed = (r) => r.signal || (r.exit !== 0 && /^Node\.js v\d+/m.test(r.out));
const firstError = (r) => (r.signal ? `killed by ${r.signal}`
  : (r.out.split('\n').find((l) => /^\w*Error\b/.test(l)) || `exit ${r.exit}`).trim());

// The suite's own log names the check that follows each run, so a difference says where it is.
function labeller(log) {
  let lines = [];
  try { lines = readFileSync(log, 'utf8').split('\n'); } catch { /* no log: no label */ }
  return (at) => {
    const l = lines.slice(at).find((x) => /^(ok|FAIL) /.test(x));
    return l ? ` (before: ${l.replace(/^(ok|FAIL) +/, '')})` : '';
  };
}

function runs(dir) {
  const m = new Map();
  if (!existsSync(dir)) return m;
  for (const f of readdirSync(dir)) if (/^\d+\.json$/.test(f)) { const r = readJson(join(dir, f)); if (r) m.set(r.run, r); }
  return m;
}

// The lines outside a longest common subsequence: what only the base printed, and only the head; and
// the lines it matched, in order, as [base, head].
function lineDiff(a, b, eq = (x, y) => x === y) {
  const L = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) L[i][j] = eq(a[i], b[j]) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  }
  const base = [], head = [], matched = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    if (eq(a[i], b[j])) matched.push([a[i++], b[j++]]); else if (L[i + 1][j] >= L[i][j + 1]) base.push(a[i++]); else head.push(b[j++]);
  }
  return { base: base.concat(a.slice(i)), head: head.concat(b.slice(j)), matched };
}

function diff(args) {
  // Where to write what differs as JSON as well (--json=<file>, for settle), and which suites' base
  // records an earlier comparison made: all of them, or those named.
  const json = /^--json=(.+)$/.exec(args[0] || '');
  if (json) args = args.slice(1);
  const flag = /^--base-cached(?:=(.*))?$/.exec(args[0] || '');
  const cachedSuites = flag && flag[1] !== undefined ? new Set(flag[1].split(',').filter(Boolean)) : null;
  const [baseDir, headDir, ...roots] = flag ? args.slice(1) : args;
  const norm = normalizer(roots);
  const suites = [...new Set([...readdirSync(baseDir), ...readdirSync(headDir)])]
    .filter((s) => !s.endsWith('.log')).sort();
  let differ = 0, notCompared = 0, compared = 0;
  // Each difference as a block of the lines printed for it, keyed by its suite and run (or check), so
  // a second replay's can be matched to the first's (settle).
  const blocks = [];
  const say = (s, key, suite, kind = 'differ') => {
    console.log(s);
    if (key) blocks.push({ key, suite, kind, lines: [s] });
    else blocks.at(-1)?.lines.push(s);
  };
  for (const suite of suites) {
    baseCached = !!flag && (!cachedSuites || cachedSuites.has(suite));
    const b = runs(join(baseDir, suite)), h = runs(join(headDir, suite));
    const cb = clock(b), ch = clock(h);
    const label = labeller(join(baseDir, `${suite}.log`));
    // A check of the base's that fails on one tree only: the suite's own verdict on the difference.
    const fails = (d) => { try { return readFileSync(join(d, `${suite}.log`), 'utf8').split('\n').filter((l) => /^FAIL /.test(l)).map((l) => l.replace(/^FAIL +/, '')); } catch { return []; } };
    const fd = lineDiff(fails(baseDir).map(norm), fails(headDir).map(norm));
    for (const [side, names] of [['base', fd.base], ['head', fd.head]]) {
      for (const n of names) { differ++; say(`${suite}: a check fails on the ${side} only: ${n}`, `${suite} check ${side} ${n}`, suite); }
    }
    if (!b.size && !h.size) { notCompared++; say(`${suite}: not compared: no pass ran on either tree`, `${suite} none`, suite, 'not compared'); continue; }
    const all = [...new Set([...b.keys(), ...h.keys()])].sort((x, y) => x - y);
    for (const n of all) {
      const rb = b.get(n), rh = h.get(n);
      const where = `${suite} run ${n}${label((rb || rh).at_line)}`;
      if (!rb || !rh) { notCompared++; say(`${where}: not compared: the pass ran only on the ${rb ? 'base' : 'head'}`, `${suite} run ${n}`, suite, 'not compared'); continue; }
      if (crashed(rb) !== crashed(rh)) {
        notCompared++;
        const bad = crashed(rb) ? rb : rh;
        say(`${where}: not compared: the pass failed to run on the ${bad === rb ? 'base' : 'head'}: ${norm(firstError(bad))}`, `${suite} run ${n}`, suite, 'not compared');
        continue;
      }
      compared++;
      const lines = [], nb = renamer(), nh = renamer();
      if (rb.exit !== rh.exit || rb.signal !== rh.signal) lines.push(`  exit: base ${rb.signal || rb.exit}, head ${rh.signal || rh.exit}`);
      const qb = flatten(rb, norm, nb), qh = flatten(rh, norm, nh);
      const match = (x, y) => same(x, y, n, cb, ch), pair = pairer();
      // A ticket keyed by an id each tree made up is one ticket on both by its name in the key, so the
      // values behind one name are a pair from the start.
      for (const tag of ['SHA', 'PORT']) {
        const byName = new Map([...nh.seen[tag]].map(([v, name]) => [name, v]));
        for (const [v, name] of nb.seen[tag]) if (byName.has(name)) pair.seed(tag, v, byName.get(name));
      }
      const held = (x, y) => { const p = match(x, y); return p != null && pair.check(x, y, p); };
      for (const k of [...new Set([...qb.keys(), ...qh.keys()])].sort()) {
        const vb = qb.has(k) ? item(qb.get(k), nb) : null, vh = qh.has(k) ? item(qh.get(k), nh) : null;
        if (vb && vh && held(vb, vh)) continue;
        const sb = vb ? show(vb, vh ? [vh] : []) : '(absent)', sh = vh ? show(vh, vb ? [vb] : []) : '(absent)';
        lines.push(`  queue ${k}: base ${sb}, head ${sh}`);
      }
      const ob = norm(rb.out).split('\n').map((l) => item(l, nb)), oh = norm(rh.out).split('\n').map((l) => item(l, nh));
      const d = lineDiff(ob, oh, (x, y) => match(x, y) != null);
      // Matched lines whose SHAs or ports do not stand one for one differ too, where they were printed.
      const differs = new Set([...d.base, ...d.head]);
      for (const [x, y] of d.matched) if (!pair.check(x, y, match(x, y))) { differs.add(x); differs.add(y); }
      const db = ob.filter((l) => differs.has(l)), dh = oh.filter((l) => differs.has(l));
      for (const l of db) lines.push(`  output base: ${show(l, dh)}`);
      for (const l of dh) lines.push(`  output head: ${show(l, db)}`);
      if (lines.length) { differ++; say(`${where}:`, `${suite} run ${n}`, suite); lines.forEach((l) => say(l)); }
    }
  }
  const summary = `compare_pass: ${compared} pass run(s) compared, ${differ} differ, ${notCompared} not compared`;
  console.log(summary);
  if (json) writeFileSync(json[1], JSON.stringify({ compared, differ, notCompared, summary, blocks }));
  process.exitCode = notCompared ? 2 : differ ? 1 : 0;
}

// The suites a diff --json listed a difference in, one a line.
function suitesOf([file]) {
  const d = readJson(file);
  for (const s of new Set((d?.blocks ?? []).filter((b) => b.kind === 'differ').map((b) => b.suite))) console.log(s);
}

// The first replay's differences against a second replay of the suites they were in: a difference
// (a suite's run, or a check) both replays list fails, printed as the first listed it; one only one of
// them lists is printed as flaked and fails nothing. Where nothing flaked, the output is the first
// replay's, word for word. A second replay that left a run not compared, or whose differences could not
// be read, settles nothing: every first difference stands. Exit 0 when nothing differs on both, 1 when
// something does, 2 when the first replay's differences could not be read.
function settle([firstFile, secondFile]) {
  const a = readJson(firstFile), b = readJson(secondFile);
  const say = (s) => console.log(s);
  if (!a) { say(`compare_pass: could not read ${firstFile}`); process.exitCode = 2; return; }
  // A second replay that could not be read, or left a run not compared, settles nothing: every
  // difference the first listed stands, and still differs (exit 1).
  if (!b || b.notCompared) {
    a.blocks.forEach((x) => x.lines.forEach(say));
    say(a.summary);
    if (!b) say(`compare_pass: could not read the second replay's differences (${secondFile}), so every difference above stands`);
    else {
      b.blocks.filter((x) => x.kind === 'not compared').forEach((x) => x.lines.forEach((l) => say(`second replay: ${l}`)));
      say(`compare_pass: the second replay left ${b.notCompared} run(s) not compared, so every difference above stands`);
    }
    process.exitCode = 1;
    return;
  }
  const keysA = new Set(a.blocks.map((x) => x.key)), keysB = new Set(b.blocks.map((x) => x.key));
  const kept = a.blocks.filter((x) => keysB.has(x.key));
  const flaked = [...a.blocks.filter((x) => !keysB.has(x.key)).map((x) => ['first', x]),
    ...b.blocks.filter((x) => !keysA.has(x.key)).map((x) => ['second', x])];
  kept.forEach((x) => x.lines.forEach(say));
  if (!flaked.length) { say(a.summary); process.exitCode = 1; return; }
  for (const [which, x] of flaked) {
    say(`flaked (on the ${which} replay only): ${x.lines[0]}`);
    x.lines.slice(1).forEach(say);
  }
  say(`compare_pass: ${a.compared} pass run(s) compared, ${kept.length} differ, ${a.notCompared} not compared, ${flaked.length} flaked (listed by one replay of two only)`);
  process.exitCode = kept.length ? 1 : 0;
}

// Exit 0 when no pass in a tree's records (of only the suites named, if any) crashed, 1 when one did,
// naming the first that did.
function clean([dir, ...only]) {
  for (const s of readdirSync(dir).filter((f) => !f.endsWith('.log') && (!only.length || only.includes(f))).sort()) {
    const r = [...runs(join(dir, s)).values()].find(crashed);
    if (r) { console.log(`${s} run ${r.run}: the pass failed to run: ${firstError(r)}`); process.exitCode = 1; return; }
  }
}

if (mode === 'record') record(args);
else if (mode === 'diff') diff(args);
else if (mode === 'clean') clean(args);
else if (mode === 'suites') suitesOf(args);
else if (mode === 'settle') settle(args);
else { console.error('usage: compare_pass.mjs record <node args...> | diff [--json=<file>] [--base-cached[=<suite>,...]] <base records> <head records> <tree>... | clean <records> [<suite>...] | suites <diff json> | settle <first diff json> <second diff json>'); process.exitCode = 2; }
