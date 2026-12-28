// What Desk's Settings screen reads (screen-spec §9), for desk-ui.mjs, and the one thing it changes, the
// behaviour switches: the rest of a repo's desk setup changes only through /desk-setup, and a subscription
// only from Usage & costs.
//   behavioursView()        GET /api/settings/behaviours    every on/off setting, its words and its value here and in each repo
//   setBehaviour()          PUT /api/settings/behaviours/<name>/machine|repos  desk-env machine set or repo set, read back
//   repoSettings(slug)      GET /api/settings/repos/<slug>  a repo's config rows, grouped, each with its meaning
//   subscriptionsView()     GET /api/settings/subscriptions every Claude and Codex subscription, with its badge
//   installView()           GET /api/settings/install       the install, GitHub main and the auto-release state line
//   appState()              the app build the server serves, a build that failed, and the installed commit:
//                           /api/meta carries it, and the `server` event says when it moves
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnAsync } from './build-memo.mjs';
import { uiFailedFile, uiStampFile } from './desk-app.mjs';
import * as E from './desk-env.mjs';
import { mainCommitsBetween, readInstalled } from './installed.mjs';
import { readSubscriptions, tilde } from './logins.mjs';
import { answerOf as standingAnswerOf } from './standing.mjs';
import { BEHAVIOURS, GROUPS } from './behaviours.mjs';
import { configRowOf, switchArgs, switchResult } from './whats-new.mjs';

const short = (sha) => String(sha ?? '').slice(0, 8);
const yes = (v) => /^yes\b/i.test(String(v ?? '').trim());

// A standing class's own row, where set, decides over the legacy row Settings shows (standing.mjs
// answerOf): its meaning, then the row that decided. `orUnset(id)` reads the repo's §3 rows as
// permissionOrUnset does: null unset.
const standingRow = (cls, orUnset) => {
  const a = standingAnswerOf(cls, { orUnset });
  return a.by === 'row' ? a : null;
};
const decidedBy = (a) => ` (${a.why.replace(/^config §3 /, '')}, which decides over this row)`;

// What §3 pr-merge-green does, as desk-env mergeGrant reads it: standing-merge where set, else with
// autopilot-merge. Settings has no batch, so mergeGrant is asked with no batch and with one that
// approved merging at Stage 3, and the second is said, not read.
export function mergeMeaning(v, orUnset) {
  const s = standingRow('merge', orUnset);
  if (s) {
    if (s.answer === 'yes') return `Workers merge a PR once its checks pass${decidedBy(s)}.`;
    if (s.answer === 'tap') return `Workers merge a PR once its checks pass and you have approved its head in the batch${decidedBy(s)}.`;
    if (s.answer === 'ask') return `Desk asks you before each merge${decidedBy(s)}.`;
    return `A person merges each PR${decidedBy(s)}.`;
  }
  if (E.mergeGrant(null, orUnset).by === 'config') return 'Workers merge a PR once its checks pass.';
  if (E.mergeGrant({ approved: { merge: true } }, orUnset).by === 'batch') {
    return `Workers merge on green only in a batch you approve merging for at Stage 3${v === 'ask' ? '; otherwise desk asks you before each merge' : ''}.`;
  }
  if (v === 'yes') return "A PR merges once its checks pass, in a session you run; workers leave theirs for you (autopilot-merge isn't yes).";
  if (v === 'ask') return 'Desk asks you before each merge.';
  return 'A person merges each PR.';
}

// What §3 pr-ready does, as the pass reads it (classPerm('undraft')): standing-undraft where set.
export function undraftMeaning(v, orUnset) {
  const s = standingRow('undraft', orUnset);
  const on = s ? s.answer === 'yes' : yes(v);
  return `${on ? 'Workers take PRs out of draft when checks pass' : 'PRs stay in draft until a person undrafts them'}${s ? decidedBy(s) : ''}.`;
}

// ---- a repo's desk setup (§9.3) -----------------------------------------------------------------

export const NOT_SET = "Desk can't use this until it's set.";
const nonzero = (v) => /[1-9]/.test(String(v ?? ''));
const dollars = (v) => (/^\d+(\.\d+)?$/.test(String(v)) ? `$${v}` : String(v));
// The rows Settings shows, in §9.3's groups. `meaning(value, values, orUnset)` says what the set value
// does; `orUnset(id)` reads another §3 row of the same repo, null unset. A row with a `standing` class
// is shown with its meaning even unset, where that class's own row is set and so decides.
export const REPO_ROWS = [
  // §3's rows are permissions (permissionOrUnset), the rest config rows (repoConfigValue).
  { group: 'Autonomy (§3)', id: 'pr-merge-green', label: 'Merge on green', perm: true, standing: 'merge', meaning: (v, _, orUnset) => mergeMeaning(v, orUnset) },
  { group: 'Autonomy (§3)', id: 'pr-ready', label: 'Undraft PRs', perm: true, standing: 'undraft',
    meaning: (v, _, orUnset) => undraftMeaning(v, orUnset) },
  { group: 'Autonomy (§3)', id: 'autopilot-judgement', label: 'Take judgement calls', perm: true,
    meaning: (v) => (yes(v) ? 'Workers take product, design and wording calls themselves, and log each one.' : 'Workers ask you before a product, design or wording call.') },
  { group: 'Capacity (§3b)', id: 'concurrency', label: 'Concurrency cap',
    value: (v) => String(E.concurrencyLimits(v).cap),
    meaning: (v) => { const n = E.concurrencyLimits(v).cap; return `Up to ${n} worker${n === 1 ? '' : 's'} for this repo.`; } },
  { group: 'Capacity (§3b)', id: 'memory-ceiling', label: 'Memory ceiling', value: (v) => (/^\d+(\.\d+)?$/.test(v) ? `${v} GiB` : v),
    meaning: () => 'No new worker starts above this.' },
  { group: 'Spend', id: 'worker-budget', label: 'Per-worker budget', value: dollars,
    meaning: (v) => (nonzero(v) ? 'The most one worker spends on a ticket before it stops.' : 'No limit on one worker.') },
  { group: 'Spend', id: 'batch-budget', label: 'Per-batch budget', value: dollars,
    meaning: (v) => (nonzero(v) ? 'The most one batch spends before its workers stop.' : 'No limit on one batch.') },
  { group: 'Checks (§4)', id: 'required-checks', label: 'Required checks', list: true, meaning: () => 'A PR merges only once these pass.' },
  { group: 'People', id: 'jira-site', label: 'Jira site', meaning: () => 'Ticket keys link here.' },
  { group: 'People', id: 'code-reviewer', label: 'Code reviewer', meaning: () => 'Reads the review findings on each PR.' },
  { group: 'People', id: 'product-owner', label: 'Product owner', meaning: () => 'Answers the product questions workers ask.' },
];

// -> { slug, name, rows: [{ group, id, label, value, meaning, set }] } | { slug, name, error }. A row
// with no value of its own (blank, TODO or missing) is `Not set`.
export function repoSettings(slug, root = E.deskConfigRoot()) {
  const name = E.shortName(slug);
  if (!existsSync(join(root, 'repos', slug, 'config.md'))) {
    return { slug, name, error: `Can't read ${name}'s desk setup (desk-config.md missing). Run /desk-setup to create it.` };
  }
  const orUnset = (id) => E.repoPermissionOrUnset(slug, id, root);
  const rows = REPO_ROWS.map((r) => {
    const values = r.list ? (E.repoConfigValues(slug, r.id, root) ?? []) : null;
    const raw = r.list ? (values.length ? values.join(', ') : null)
      : r.perm ? E.repoPermissionOrUnset(slug, r.id, root) : E.repoConfigValue(slug, r.id, root);
    if (raw == null || raw === '') {
      const decides = r.standing && standingRow(r.standing, orUnset);
      return { group: r.group, id: r.id, label: r.label, value: 'Not set', meaning: decides ? r.meaning(raw, values, orUnset) : NOT_SET, set: false };
    }
    return { group: r.group, id: r.id, label: r.label, value: r.value ? r.value(raw) : String(raw), meaning: r.meaning(raw, values, orUnset), set: true };
  });
  return { slug, name, rows };
}

// ---- behaviour switches ---------------------------------------------------------------------------

// The order the page draws rows in; a registry row not named here follows them, in the registry's order.
export const DRAWN = ['borrow-idle', 'slot-candidates', 'admit-candidates', 'handoff-requeue', 'fix-try-wake', 'fix-shared-cause', 'pushed-cloud',
  'shadow-review', 'conflict-carry', 'cloud-auto-mode', 'baseline-checks', 'promotion-standing-item', 'person-use', 'worker-cap-adjust', 'vmmem-reclaim'];
const drawnAt = (r) => { const i = DRAWN.indexOf(r.name); return i < 0 ? DRAWN.length : i; };
const sentence = (s) => `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;

// Repo setting `name` as it reads in the repo whose config file is `config`, or null where that can't be read.
export function repoValueOf(name, config) {
  try { return E.behaviourValue(name, E.parseConfigFile(config)).value; } catch { return null; }
}
// Every row of the behaviour registry as it reads now, whoever set it.
// -> { repos: [{ slug, name }], groups: [heading], settings: [{ name, where, label, short, group, shadow, what,
// shipped, default, configRow, value, repos }] }: `value` is this computer's (its machine profile, else the
// channel or default), and `repos` a repo setting's value by slug, null for a machine setting.
export function behavioursView() {
  E.forgetMachineProfile();
  const repos = E.configuredRepos(undefined, { tolerant: true });
  const names = E.shownNames(repos.map((r) => r.slug));
  return {
    repos: repos.map((r, i) => ({ slug: r.slug, name: names[i] })),
    groups: GROUPS,
    settings: [...BEHAVIOURS].sort((a, b) => drawnAt(a) - drawnAt(b)).map((r) => ({
      name: r.name, where: r.where, label: r.label, short: r.short, group: r.group ?? null, shadow: r.shadow ?? null, what: sentence(r.what),
      shipped: r.shipped, default: r.default, configRow: configRowOf(r.name), value: E.machineBehaviour(r.name).value,
      repos: r.where === 'repo' ? Object.fromEntries(repos.map((x) => [x.slug, repoValueOf(r.name, x.config)])) : null,
    })),
  };
}

// Sets `name` to `want` through `run(args)`, a desk-env run ({ exit, stdout, stderr }), one at a time: in the
// machine profile, or with `slugs` in each of those repos' configs that reads another value, each in that repo's
// turn (`inTurn(slug, job)`), as another write to its config would lose this one or be lost. Each write is read
// back. -> [{ slug, was, exit, ok, said }], one per write made
export async function setBehaviour(name, want, slugs, run, inTurn) {
  const write = async (slug, was) => {
    const r = await run(switchArgs(name, want, slug));
    return { slug, was, exit: r.exit, ...switchResult(name, want, { code: r.exit, out: r.stdout, err: r.stderr }, { slug }) };
  };
  if (!slugs) { E.forgetMachineProfile(); return [await write(null, E.machineBehaviour(name).value)]; }
  const out = [];
  for (const { slug, config } of E.configuredRepos(undefined, { tolerant: true }).filter((r) => slugs.includes(r.slug))) {
    await inTurn(slug, async () => {
      const was = repoValueOf(name, config);
      if (was === want) return;
      try { out.push(await write(slug, was)); } catch (e) { out.push({ slug, was, exit: null, ok: false, said: `Not turned ${want}: ${String(e?.message ?? e).split('\n')[0]}` }); }
    });
  }
  return out;
}

// ---- subscriptions (§9.5) -----------------------------------------------------------------------

// The badge rule, here and in Usage & costs: Default, else Off, else Pinned · N repos, else Unused.
export function badgeOf(l) {
  if (l.default) return 'Default';
  if (l.off) return 'Off';
  const n = l.pinned?.length ?? 0;
  return n ? `Pinned · ${n} repo${n === 1 ? '' : 's'}` : 'Unused';
}
const and = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const TOOL = { claude: 'Claude', codex: 'Codex' };

// -> { file, rows: [{ tool, email, name, plan, badge, note }], pinned: [line] } | { file, error }.
// `logins` is desk-q's usage view's (desk-q-model.mjs usageViewJson).
export function subscriptionsView(logins, file = tilde(E.subscriptionsPath())) {
  const rows = logins.map((l) => ({
    tool: TOOL[l.tool] ?? l.tool, email: l.label ?? l.name, name: l.name ?? null, plan: l.plan ?? null, badge: badgeOf(l),
    note: l.default ? `${TOOL[l.tool] ?? l.tool} default` : l.off ? "desk won't pick it for new work." : null,
  }));
  const pinned = logins.filter((l) => l.pinned?.length).map((l) => `${and(l.pinned)} run${l.pinned.length === 1 ? 's' : ''} on ${l.label ?? l.name}${l.name ? ` (${l.name})` : ''}`);
  return { file, rows, pinned };
}
export async function readSubscriptionsView(now = Date.now()) {
  const file = tilde(E.subscriptionsPath());
  try {
    E.forgetReads();
    // desk's own reasons for rows it can't read: the page says the first, verbatim.
    const bad = readSubscriptions(E.subscriptionsPath()).errors ?? [];
    if (bad.length) return { file, error: `desk can't read ${file}: ${bad[0]}${bad.length > 1 ? ` (and ${bad.length - 1} more)` : ''}. Fix those rows first.` };
    // The logins are read in a worker thread (desk-ui-events.mjs loadOffThread): their readings walk every
    // Codex rollout log and each batch's logs, which on the server's thread held its other requests.
    const { usage } = await (await import('./desk-ui-events.mjs')).loadOffThread(now, { usage: now });
    return subscriptionsView(usage.logins, file);
  } catch (e) {
    return { file, error: `desk can't read ${file}: ${String(e.message ?? e).split('\n')[0]}. Fix those rows first.` };
  }
}

// ---- the install (§9.6) -------------------------------------------------------------------------

// git in checkout `dir` as installed.mjs gitIn runs it, { status, stdout }, but as a child the server
// does not wait on (build-memo.mjs spawnAsync): the install view is read on desk-ui's main thread,
// where a spawnSync holds every other request for as long as git takes.
const gitAsync = (dir) => (...a) => spawnAsync('git', ['-C', dir, ...a], { timeout: 10_000 });
const git = async (dir, ...a) => {
  const r = await gitAsync(dir)(...a);
  return r.status === 0 ? r.stdout.trim() : null;
};

// The state line (§9.6): { glyph, text } from what the last pass recorded and main's check on its head.
// `check` is maintenance.mjs releaseCheck's answer for `head`; `windowOpen`, the maintenance window open,
// which holds the release until it closes.
export function stateLine({ installed, head, check, release = {}, windowOpen = false }) {
  const at = short(installed), to = short(head);
  if (!head) return { glyph: '◌', text: "◌ Can't tell where GitHub main is: this checkout has never fetched it. desk tries again at the next pass." };
  if (head === installed) return { glyph: '✓', text: `✓ Up to date. Installed ${at} is GitHub main.` };
  if (windowOpen) return { glyph: '·', text: '· Waiting: the maintenance window is open. desk checks GitHub main again when it closes.' };
  if (release.blocked?.sha === head && release.blocked.why) return { glyph: '✕', text: `✕ Not installing ${to}: ${release.blocked.why}.` };
  if (check?.state === 'failure') return { glyph: '✕', text: `✕ main's tests check failed on ${to}, not installing. You stay on ${at} until a newer commit passes.` };
  // A check it could not read, or has no answer for yet, is waited on, as the release itself waits on
  // it (maintenance.mjs): only a check that passed says so.
  if (check?.state !== 'success') return { glyph: '·', text: `· Waiting for main's tests check on ${to}. desk installs it once the check passes.` };
  // The last pass held a passed commit for a worker opening its PR (maintenance.mjs autoRelease, stage7Wait).
  if (release.waiting && release.waiting.base === installed) return { glyph: '·', text: `· Waiting: a worker is opening its PR. ${to} passed its tests check. desk installs it once no worker is opening a PR.` };
  return { glyph: '·', text: `· ${to} passed its tests check. desk installs it at the next pass.` };
}

// `check(src, sha, real)` gives releaseCheckAsync's answer, or a promise of it (desk-ui.mjs passes its
// cached read, which calls `real`);
// `release` is release.json. Both are passed in by the tests.
export async function installView({ check = null, release = null, updates = null } = {}) {
  const M = await import('./maintenance.mjs');
  const inst = readInstalled();
  // The checkout the auto-release fetches GitHub main into: the clean clone where there is one
  // (maintenance.mjs releaseSource), so a rollback to a release installed from the checkout itself never
  // reads that checkout's stale origin/main.
  const clone = M.installClone();
  const src = existsSync(join(clone, '.git')) ? clone : (typeof inst?.from === 'string' && inst.from) || E.sourceCheckout();
  const rel = release ?? M.readRelease(M.maintDir());
  const head = src && existsSync(src) ? await git(src, 'rev-parse', '--verify', '-q', 'refs/remotes/origin/main') : null;
  const installed = inst?.commit ?? null;
  const ahead = head && installed && head !== installed ? await mainCommitsBetween(gitAsync(src), installed, head) : 0;
  const c = head && installed && head !== installed ? await (check ?? M.releaseCheckAsync)(src, head, M.releaseCheckAsync) : null;
  return {
    checkout: src ? tilde(src) : null,
    checked_at: rel.fetched_at ?? null,
    installed: installed && { commit: installed, at: inst.at ?? null },
    main: head && { commit: head, ahead, check: head === installed ? 'success' : c?.state ?? 'pending' },
    state: stateLine({ installed, head, check: c, release: rel, windowOpen: M.windowOpen() }),
    updates,
  };
}

// ---- skill and plugin updates (§9.6 Skills & plugins) -------------------------------------------

export const UPDATES_EVERY_MS = 6 * 60 * 60 * 1000;
const UPDATES_TIMEOUT_MS = 5 * 60 * 1000;
const runJson = (file, args) => new Promise((resolve) => {
  execFile(file, args, { shell: false, timeout: UPDATES_TIMEOUT_MS, maxBuffer: 4 << 20, encoding: 'utf8' },
    // outdated and plugins exit 10 when anything is outdated, and outdated exits 3 when a source could
    // not be read (its JSON names them in `errors`): both are answers, not failures.
    (err, stdout) => { try { resolve(err && err.code !== 10 && err.code !== 3 ? null : JSON.parse(stdout)); } catch { resolve(null); } });
});
// skills-upstream's answers counted: { count, names, at, partial } or null when neither could be read.
// `partial` is a side that could not be read, a skill source that errored or a plugin it could not
// compare: the count may be short.
export function countUpdates(skills, plugins, at) {
  if (!skills && !plugins) return null;
  const pl = Array.isArray(plugins) ? plugins : [];
  const names = [...(skills?.results ?? []).filter((r) => r.outdated).map((r) => r.name),
    ...pl.filter((p) => p.status === 'outdated').map((p) => `plugin ${p.plugin}`)];
  const partial = !skills || !Array.isArray(plugins) || (skills.errors?.length ?? 0) > 0 || pl.some((p) => p.status === 'unknown');
  return { count: names.length, names, at, partial };
}
// Runs the checkout's skills-upstream, which reads GitHub: in the background, at most every 6 h.
export async function readUpdates(now = Date.now()) {
  const from = readInstalled()?.from;
  const bin = typeof from === 'string' && from ? join(from, 'bin', 'skills-upstream') : null;
  if (!bin || !existsSync(bin)) return null;
  const [skills, plugins] = await Promise.all([runJson(bin, ['outdated', '--json']), runJson(bin, ['plugins', '--json'])]);
  return countUpdates(skills, plugins, new Date(now).toISOString());
}

// ---- the app build -----------------------------------------------------------------------------

const readLine = (f) => { try { return readFileSync(f, 'utf8').trim() || null; } catch { return null; } };
// -> { app: { build, failed }, installed }: `failed` is the source hash that did not build, null when
// the last build went in.
export function appState() {
  return { app: { build: readLine(uiStampFile()), failed: readLine(uiFailedFile()) }, installed: readInstalled()?.commit ?? null };
}
