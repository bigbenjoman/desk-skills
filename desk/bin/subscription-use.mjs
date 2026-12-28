// What this month's Claude and Codex use would cost at API list prices, by repo and by login: a measure
// of the work the subscriptions bought, never a bill. Claude's is every request in the session
// transcripts of every login (claude-logins.mjs projectsDirs), worker and interactive alike, counted
// once by request id and priced as cache-report.mjs prices one. Codex's is every token_count event in
// each Codex login's session logs, priced at worker-cost.mjs CODEX_PRICES by the model its session ran.
// A session belongs to the configured repo whose primary checkout or worktrees folder holds its working
// folder, and to the login whose folder it was read from. Reading every transcript takes seconds, so
// cost-cache.mjs reads this in the background and keeps it in use.json; desk-q only reads that file.
import { readFileSync, statSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { addRequestTokens, isSubagentFile, keepRequest, sessionOfFile, transcriptCaller, transcripts, requestOf, requestUsd, worktreeDirs } from './cache-report.mjs';
import { projectsDirs } from './claude-logins.mjs';
import { codexLogins, logText, rolloutLogs } from './codex-usage.mjs';
import { configuredRepos, repoDirs, subscriptionsPath } from './desk-env.mjs';
import { jsonEvents } from './jsonl-rows.mjs';
import { isDir, readSubscriptions } from './logins.mjs';
import { TOKEN_KINDS, codexPrices } from './worker-cost.mjs';

// Every configured repo's folders: its primary checkout and its worktrees folder.  -> [{ slug, dirs }]
export const repoPlaces = (root) => configuredRepos(root).map(({ slug }) => {
  const d = repoDirs(slug, root);
  return { slug, dirs: [d.root, d.worktrees].filter(Boolean) };
});
// The repo a working folder is in, the deepest folder winning, or null.
export function repoOfCwd(cwd, places) {
  let best = null;
  for (const p of places) for (const d of p.dirs) if (`${cwd}/`.startsWith(`${d}/`) && (!best || d.length > best.d.length)) best = { slug: p.slug, d };
  return best?.slug ?? null;
}

// The month `now` (UTC) falls in, as epoch ms, `to` exclusive.
export function monthWindow(now) {
  const d = new Date(now);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, from: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1), to: Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) };
}

// Each Claude request in the window across `dirs` ([{ dir: <login folder>, projects }]), counted once by
// request id, keeping its largest output: -> [{ login, cwd, r, session, caller }]. `caller` is
// cache-report.mjs callerOf's, read from a session's own transcript (`worktrees` the folders workers
// run in), and null on a subagent's transcript, whose session's caller is its own.
export function claudeRequests(dirs, { from, to }, worktrees = []) {
  const seen = new Map();
  for (const { dir, projects } of dirs) {
    for (const file of transcripts(projects)) {
      try { if (statSync(file).mtimeMs < from) continue; } catch { continue; }
      let text;
      try { text = readFileSync(file, 'utf8'); } catch { continue; }
      const all = jsonEvents(text);
      const fileCwd = all.find((d) => d.cwd)?.cwd ?? '';
      const session = sessionOfFile(file);
      const caller = isSubagentFile(file) ? null : transcriptCaller(all, worktrees);
      for (const d of all) {
        const r = requestOf(d);
        if (!r || !(r.at >= from && r.at < to)) continue;
        keepRequest(seen, r, { login: dir, cwd: d.cwd ?? fileCwd, session, caller });
      }
    }
  }
  return [...seen.values()];
}

// The tokens of requests `reqs` (claudeRequests') by session: { <session>: { slug, caller, input, output,
// cache_read, cache_write } }, each session's repo the one its first request's folder is in, and its
// caller its own transcript's (`other` where only a subagent's was read). The usage ledger reconciles
// its lines against it (usage-ledger.mjs reconcile).
export function sessionTokens(reqs, places) {
  const out = {};
  for (const { cwd, r, session, caller } of reqs) {
    if (!session) continue;
    const s = (out[session] ??= { slug: repoOfCwd(cwd, places), caller: null, ...Object.fromEntries(TOKEN_KINDS.map((k) => [k, 0])) });
    if (caller) s.caller = caller;
    addRequestTokens(s, r);
  }
  for (const s of Object.values(out)) s.caller ??= 'other';
  return out;
}

// One Codex session log's turns in the window, from the running total each token_count event carries:
// each event adds what the total grew by, priced by the session's model then, the long-context rate
// where that turn's input was past the model's threshold, null on a model with no price.
//   -> { id: the session's own id or null, cwd, turns: [{ at, model, usd }] }
export function codexTurns(text, { from, to }) {
  let id = null, cwd = '', model = null, prev = null;
  const turns = [];
  const n = (v) => Number(v) || 0;
  for (const e of jsonEvents(text)) {
    const p = e.payload;
    if (e.type === 'session_meta' && typeof p?.id === 'string') id ??= p.id;
    if (e.type === 'session_meta' && typeof p?.cwd === 'string') cwd = p.cwd;
    if (e.type === 'turn_context' && typeof p?.model === 'string') { model = p.model; if (typeof p.cwd === 'string' && !cwd) cwd = p.cwd; }
    const total = p?.type === 'token_count' ? p.info?.total_token_usage : null;
    if (!total) continue;
    const grew = { input: n(total.input_tokens) - n(prev?.input_tokens), read: n(total.cached_input_tokens) - n(prev?.cached_input_tokens), output: n(total.output_tokens) - n(prev?.output_tokens) };
    prev = total;
    const at = Date.parse(e.timestamp);
    if (!(at >= from && at < to) || grew.input + grew.read + grew.output <= 0) continue;
    const base = codexPrices(model);
    if (!base) { turns.push({ at, model, usd: null }); continue; }
    const price = n(p.info.last_token_usage?.input_tokens) > base.long.above ? base.long : base;
    turns.push({ at, model, usd: (Math.max(0, grew.input - grew.read) * price.input + Math.max(0, grew.read) * price.read + Math.max(0, grew.output) * price.output) / 1e6 });
  }
  return { id, cwd, turns };
}
// What one whole Codex session log cost, its turns' dollars added up.
//   -> { usd, why }: `usd` null, with why, where a turn has no price or the log dates none
export function codexSessionUsd(text) {
  const { turns } = codexTurns(text, { from: -Infinity, to: Infinity });
  const unpriced = [...new Set(turns.filter((x) => x.usd == null).map((x) => x.model ?? 'a model its session log does not name'))];
  const why = unpriced.length ? `no API price is known for ${unpriced.join(', ')}` : turns.length ? null : 'the run\'s Codex session log dates none of its turns, so they have no price';
  return { usd: why ? null : turns.reduce((n, x) => n + x.usd, 0), why };
}
// Every Codex session log under login folders `dirs` written to since the window opened, read one at a
// time.  -> { login, session: its own id, else its log's name, cwd, turns }
export function* codexSessions(dirs, w) {
  for (const login of dirs) {
    for (const { path, st } of rolloutLogs(login) ?? []) {
      if (st.mtimeMs < w.from) continue;
      const { id, cwd, turns } = codexTurns(logText(path, st.size, true), w);
      yield { login, session: id ?? basename(path), cwd, turns };
    }
  }
}

// Every Claude login folder with its transcripts.  -> [{ dir, projects }]
export const claudeUseDirs = () => projectsDirs().map((projects) => ({ dir: dirname(projects), projects }));
// The folders workers run in, [] where no config can be read.
export const workerDirs = () => { try { return worktreeDirs(); } catch { return []; } };

// Every Codex login folder this month's sessions may be in: each login, then each removed one whose
// folder is still there, as Claude's projectsDirs counts removed logins too.  -> [dir]
export function codexUseDirs(subs = readSubscriptions(subscriptionsPath())) {
  const dirs = codexLogins().map((l) => l.dir);
  for (const r of subs.removed) if (r.tool === 'codex' && isDir(r.dir) && !dirs.includes(r.dir)) dirs.push(r.dir);
  return dirs;
}

// This month's use.  -> { v, at, period: { year, month }, repos: { <slug>: { claude, codex } },
//   logins: [{ tool, dir, usd, repos: [slug] }], other: { claude, codex }, unpriced: { claude, codex },
//   sessions: sessionTokens' Claude tokens by session }
// `other` is use in no configured repo; `unpriced` counts requests or turns on a model with no price.
export function readUse({ now = Date.now(), places = repoPlaces(), claudeDirs = claudeUseDirs(),
  codexDirs = codexUseDirs(), worktrees = workerDirs() } = {}) {
  const w = monthWindow(now);
  const out = { v: 1, at: now, period: { year: w.year, month: w.month }, repos: {}, logins: [], other: { claude: 0, codex: 0 }, unpriced: { claude: 0, codex: 0 }, sessions: {} };
  const logins = new Map();
  const add = (tool, dir, cwd, usd) => {
    const slug = repoOfCwd(cwd, places);
    if (slug) { out.repos[slug] ??= { claude: 0, codex: 0 }; out.repos[slug][tool] += usd; } else out.other[tool] += usd;
    const k = `${tool}\u0000${dir}`;
    if (!logins.has(k)) logins.set(k, { tool, dir, usd: 0, repos: new Set() });
    const l = logins.get(k);
    l.usd += usd;
    if (slug) l.repos.add(slug);
  };
  const reqs = claudeRequests(claudeDirs, w, worktrees);
  out.sessions = sessionTokens(reqs, places);
  for (const { login, cwd, r } of reqs) {
    const usd = requestUsd(r);
    if (!usd) { out.unpriced.claude += 1; continue; }
    add('claude', login, cwd, usd.total);
  }
  for (const { login, cwd, turns } of codexSessions(codexDirs, w)) {
    out.unpriced.codex += turns.filter((x) => x.usd == null).length;
    const usd = turns.reduce((s, x) => s + (x.usd ?? 0), 0);
    if (usd > 0) add('codex', login, cwd, usd);
  }
  out.logins = [...logins.values()].map((l) => ({ ...l, repos: [...l.repos].sort() }));
  return out;
}
