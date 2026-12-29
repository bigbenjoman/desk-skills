// suite: cloud usage hook (a desk cloud session's usage pushed, encrypted, to a usage ref when it stops)
// layer: L2
// covers: desk/bin/cloud-usage-hook.mjs desk/bin/cloud-env.mjs desk/bin/cloud-worker.mjs
// cloud-usage-hook.mjs on scratch transcripts and a scratch origin: the desk brief marker, the total of a
// transcript and its subagents, the payload sealed to the installer's key, the one usage ref a stop
// pushes, the inert cases (a local session, a remote one without the marker), the hook run as a
// script, and cloud-env.mjs usageBlock installing it. Scratch directories only.
import { chmodSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';
import { briefMark, briefOf, installerOf, newKey, open, parseUsageRef, runHook, seal, stampOf, totalUsage, transcriptFiles, usageRef, refusalOf, refusedLine, refusedReason, USAGE_REF_ROOT, PAYLOAD_FILE } from '../desk/bin/cloud-usage-hook.mjs';
import { cloudFixPrompt, cloudPrompt } from '../desk/bin/cloud-worker.mjs';
import { usageBlock } from '../desk/bin/cloud-env.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const HOOK = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'cloud-usage-hook.mjs');
const S = scratch('desk-usage-hook-');
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();

// ---- the marker ----
const A = newKey();
const B = newKey();
const BRANCH = 'feat/K-1-widgets';
t('the installer id is the key\'s fingerprint, 16 hex', [/^[0-9a-f]{16}$/.test(A.installer), installerOf(A.public) === A.installer, A.installer !== B.installer], [true, true, true]);
const prompt = cloudPrompt({ key: 'K-1', repo: 'acme/widgets', base: 'main', branch: BRANCH, text: 'Do the thing.', tests: [], rules: [], usage: A.installer });
t('AC1 a brief with an installer ends with the desk brief marker', prompt.trim().split('\n').at(-1), briefMark({ installer: A.installer, branch: BRANCH }));
t('AC5 a brief with no installer carries no marker', cloudPrompt({ key: 'K-1', repo: 'acme/widgets', base: 'main', branch: BRANCH, text: 'x', tests: [], rules: [] }).includes('desk-brief'), false);
// A fix try starts a new session desk started: its brief carries the same marker, so its stop pushes too.
const fixTry = { try: 1, of: 2, pr: 40, kind: 'checks', head: 'aaaa1111bbbb2222', checks: [{ name: 'Lint', url: 'https://ci/run/7' }] };
const fixPrompt = cloudFixPrompt({ key: 'K-1', repo: 'acme/widgets', pr: 40, branch: BRANCH, fix: fixTry, rules: {}, text: 'Do the thing.', usage: A.installer });
t('AC1 a fix try\'s brief with an installer ends with the desk brief marker', fixPrompt.trim().split('\n').at(-1), briefMark({ installer: A.installer, branch: BRANCH }));
t('AC5 a fix try\'s brief with no installer carries no marker', cloudFixPrompt({ key: 'K-1', repo: 'acme/widgets', pr: 40, branch: BRANCH, fix: fixTry, rules: {}, text: 'x' }).includes('desk-brief'), false);
const user = (content, extra = {}) => ({ type: 'user', message: { role: 'user', content }, ...extra });
t('the marker is read from the first prompt, string content', briefOf([user(prompt)]), { installer: A.installer, branch: BRANCH });
t('the marker is read from the first prompt, text blocks', briefOf([user([{ type: 'text', text: prompt }])]), { installer: A.installer, branch: BRANCH });
t('AC1 the marker is read from a fix try\'s first prompt', briefOf([user(fixPrompt)]), { installer: A.installer, branch: BRANCH });
t('AC5 a marker only in a later prompt is no brief', briefOf([user('hello'), user(prompt)]), null);
t('a subagent\'s prompt is not the session\'s first', briefOf([user(prompt, { isSidechain: true }), user('hello')]), null);
t('a marker naming a branch that is no ref name is refused', briefOf([user('<!-- desk-brief installer=0123456789abcdef branch=../x -->')]), null);

// ---- sealing ----
const plain = JSON.stringify({ ticket: 'K-1', model: 'claude-opus-x', tokens: { input: 12345 } });
const env = seal(plain, A.public);
t('AC2 the envelope opens with the installer\'s key', open(env, A.private), plain);
let other = null;
try { open(env, B.private); } catch (e) { other = 'refused'; }
t('AC2/AC4 it does not open with another installer\'s key', other, 'refused');
t('AC2 the envelope names no ticket, model or usage', ['K-1', 'claude-opus', '12345', 'tokens', 'widgets'].filter((x) => env.includes(x)), []);
t('two seals of one payload differ (a fresh key and iv each)', seal(plain, A.public) === env, false);

// ---- the ref ----
const at = new Date('2026-12-09T10:11:12.345Z');
t('a stamp sorts by time, to the millisecond', stampOf(at), '20261209101112345');
const ref = usageRef({ installer: A.installer, branch: BRANCH, stamp: stampOf(at) });
t('AC1 the ref is the branch desk-usage/<installer>/<branch>/<stamp>', ref, `refs/heads/desk-usage/${A.installer}/${BRANCH}/20261209101112345`);
t('the ref parses back', parseUsageRef(ref), { installer: A.installer, branch: BRANCH, stamp: '20261209101112345' });
t('a branch ref is no usage ref', parseUsageRef(`refs/heads/${BRANCH}`), null);

// ---- the total ----
const proj = join(S, 'projects');
mkdirSync(join(proj, 'sess-1', 'subagents'), { recursive: true });
const asst = (id, model, u, extra = {}) => ({ type: 'assistant', requestId: id, timestamp: extra.ts ?? '2026-12-09T10:00:00.000Z', message: { id: `m-${id}`, model, usage: u }, ...extra });
const main = [
  { ...user(prompt), timestamp: '2026-12-09T09:59:00.000Z' },
  asst('r1', 'claude-opus-x', { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 }),
  // The same request logged again with more output: counted once, its largest output kept.
  asst('r1', 'claude-opus-x', { input_tokens: 10, output_tokens: 7, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 }),
  asst('r2', '<synthetic>', { input_tokens: 999, output_tokens: 999 }),
  asst('r3', 'claude-opus-x', { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 }, { ts: '2026-12-09T10:30:00.000Z' }),
];
const sub = [asst('s1', 'claude-haiku-y', { input_tokens: 50, output_tokens: 6, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, { isSidechain: true })];
const tpath = join(proj, 'sess-1.jsonl');
writeFileSync(tpath, `${main.map((d) => JSON.stringify(d)).join('\n')}\nnot json\n`);
writeFileSync(join(proj, 'sess-1', 'subagents', 'agent-a1.jsonl'), sub.map((d) => JSON.stringify(d)).join('\n'));
t('the transcript and its subagents are read', transcriptFiles(tpath, 'sess-1').map((f) => f.slice(proj.length)), ['/sess-1.jsonl', '/sess-1/subagents/agent-a1.jsonl']);
const total = totalUsage(transcriptFiles(tpath, 'sess-1'));
t('AC1 the total adds the session\'s requests and its subagents\', each request once, no synthetic one', total.tokens, { input: 61, output: 15, cache_read: 103, cache_write: 24 });
t('each model\'s tokens, and the model with the most', [total.models, total.model], [{ 'claude-opus-x': 147, 'claude-haiku-y': 56 }, 'claude-opus-x']);
t('each model\'s tokens by kind add up to its total', Object.fromEntries(Object.entries(total.model_tokens).map(([m, x]) => [m, x.input + x.output + x.cache_read + x.cache_write])), total.models);
t('and to the session\'s tokens', ['input', 'output', 'cache_read', 'cache_write'].map((k) => Object.values(total.model_tokens).reduce((s, x) => s + x[k], 0)), ['input', 'output', 'cache_read', 'cache_write'].map((k) => total.tokens[k]));
t('its requests, subagents, start and end', [total.requests, total.subagents, total.started_at, total.ended_at], [3, 1, '2026-12-09T09:59:00.000Z', '2026-12-09T10:30:00.000Z']);

t('DS-2098 AC2 each request\'s tokens, its cache writes by lifetime, for the pass to price', total.request_tokens, [['claude-opus-x', 10, 0, 20, 100, 7], ['claude-opus-x', 1, 0, 4, 3, 2], ['claude-haiku-y', 50, 0, 0, 0, 6]]);
const ttls = join(S, 'ttls.jsonl');
writeFileSync(ttls, [
  asst('w1', 'm', { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 30, cache_creation: { ephemeral_5m_input_tokens: 10, ephemeral_1h_input_tokens: 20 } }),
  asst('w2', 'm', { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 30 }, { promptCacheRequested: '5m' }),
].map((d) => JSON.stringify(d)).join('\n'));
t('DS-2098 AC2 a write\'s lifetime is the one its usage, or its request, says', totalUsage([ttls]).request_tokens.map((r) => [r[2], r[3]]), [[10, 20], [30, 0]]);

// ---- the hook against an origin ----
const origin = join(S, 'origin.git');
const work = join(S, 'work');
git(S, 'init', '--quiet', '--bare', origin);
// As claude.ai's git proxy: only branches (and this fixture's tag) are taken.
const takes = (body) => { writeFileSync(join(origin, 'hooks', 'update'), `#!/bin/sh\n${body}\n`); chmodSync(join(origin, 'hooks', 'update'), 0o755); };
takes('case "$1" in refs/heads/*|refs/tags/v1) exit 0 ;; esac\nexit 1');
git(S, 'clone', '--quiet', origin, work);
git(work, 'checkout', '--quiet', '-b', BRANCH);
writeFileSync(join(work, 'a.txt'), 'a\n');
git(work, 'add', 'a.txt');
git(work, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '-m', 'a');
git(work, 'push', '--quiet', 'origin', 'HEAD');
git(work, 'tag', 'v1');
git(work, 'push', '--quiet', 'origin', 'v1');
const keys = join(S, 'keys');
mkdirSync(keys);
writeFileSync(join(keys, `${A.installer}.json`), JSON.stringify({ installer: A.installer, public: A.public }));
const remote = { CLAUDE_CODE_REMOTE: 'true' };
const input = { session_id: 'sess-1', transcript_path: tpath, cwd: work, hook_event_name: 'Stop' };
const refsOf = () => git(work, 'ls-remote', 'origin').split('\n').filter(Boolean).map((l) => l.split('\t')[1]).sort();
const before = refsOf();
const objects = () => git(work, 'count-objects', '-v');
const state = () => [git(work, 'status', '--porcelain'), objects(), git(work, 'rev-parse', 'HEAD'), refsOf()];

const s0 = state();
t('AC5 a local session: nothing done', runHook({ input, env: {}, keysDir: keys }), { skipped: 'not a remote session' });
t('AC5 a local session changes no file, object or ref', JSON.stringify(state()) === JSON.stringify(s0), true);
const manual = join(proj, 'manual.jsonl');
writeFileSync(manual, [user('fix the login page please'), main[1]].map((d) => JSON.stringify(d)).join('\n'));
t('AC5 a manual remote session without the marker: nothing done', runHook({ input: { ...input, transcript_path: manual }, env: remote, keysDir: keys }), { skipped: 'no desk brief marker' });
t('AC5 a manual remote session changes no file, object or ref', JSON.stringify(state()) === JSON.stringify(s0), true);
t('a marker naming an installer with no key here: nothing done', runHook({ input, env: remote, keysDir: join(S, 'none') }).skipped, `no key installed for installer ${A.installer}`);
t('and nothing changed', JSON.stringify(state()) === JSON.stringify(s0), true);

t('DS-2098 the fixture remote refuses a ref that is no branch', spawnSync('git', ['push', '-q', 'origin', 'HEAD:refs/desk-usage/x'], { cwd: work }).status === 0, false);
const got = runHook({ input, env: remote, keysDir: keys, now: at });
t('DS-2098 AC1 a desk cloud session\'s stop pushes its usage ref', got, { pushed: ref });
const after = refsOf();
t('AC1 one ref is added, and it is the usage ref', after.filter((r) => !before.includes(r)), [ref]);
t('DS-2098 AC6 the worker\'s own branch lists alone, by name', git(work, 'ls-remote', '--heads', 'origin', BRANCH).split('\n').map((l) => l.split('\t')[1]), [`refs/heads/${BRANCH}`]);
t('AC6 no other branch or tag on origin changed', after.filter((r) => !r.startsWith(USAGE_REF_ROOT)), before);
t('AC6 the branch and tags still point where they did', git(work, 'ls-remote', 'origin', `refs/heads/${BRANCH}`, 'refs/tags/v1').split('\n').map((l) => l.split('\t')[0]), [git(work, 'rev-parse', 'HEAD'), git(work, 'rev-parse', 'v1')]);
t('the working tree and HEAD are untouched', [git(work, 'status', '--porcelain'), git(work, 'rev-parse', '--abbrev-ref', 'HEAD')], ['', BRANCH]);
git(work, 'fetch', '--quiet', 'origin', ref);
const pushedSha = git(work, 'ls-remote', 'origin', ref).split('\t')[0];
const blob = git(work, 'cat-file', 'blob', `${pushedSha}:${PAYLOAD_FILE}`);
t('the ref\'s commit is on no branch: it has no parent', git(work, 'rev-list', '--count', pushedSha), '1');
t('AC2 read without the key, the payload names no ticket, branch, model or usage', ['K-1', 'widgets', 'opus', 'haiku', 'tokens', '"input"', 'sess-1'].filter((x) => blob.includes(x)), []);
const payload = JSON.parse(open(blob, A.private));
t('AC1 with the key, the payload is the session\'s total', [payload.session, payload.branch, payload.tokens, payload.model, payload.subagents], ['sess-1', BRANCH, total.tokens, 'claude-opus-x', 1]);
t('the commit names no one', git(work, 'log', '-1', '--format=%an <%ae> %s', pushedSha), 'desk <desk@localhost> desk usage');

// The hook as the Stop hook runs it: JSON on stdin, exit 0, whatever happens.
const run = (env, stdin) => spawnSync(process.execPath, [HOOK], { input: stdin, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: S, ...env } });
const r1 = run({ ...remote, DESK_USAGE_KEYS: keys }, JSON.stringify(input));
t('the script pushes a second stamp and exits 0', [r1.status, /desk usage: pushed refs\/heads\/desk-usage\//.test(r1.stderr), refsOf().filter((r) => r.startsWith(USAGE_REF_ROOT)).length], [0, true, 2]);
const r2 = run({ DESK_USAGE_KEYS: keys }, JSON.stringify(input));
t('AC5 the script in a local session exits 0 and prints nothing', [r2.status, r2.stdout, r2.stderr], [0, '', '']);
const r3 = run({ ...remote, DESK_USAGE_KEYS: keys }, 'not json');
t('a stop it cannot read exits 0, said on stderr', [r3.status, r3.stderr.startsWith('desk usage: not captured')], [0, true]);
const r4 = run({ ...remote, DESK_USAGE_KEYS: keys }, JSON.stringify({ ...input, cwd: join(S, 'nogit') }));
t('a push that fails exits 0, said on stderr, and stops no turn', [r4.status, r4.stderr.startsWith('desk usage: not captured'), r4.stdout], [0, true, '']);

// ---- DS-2098 AC5: a push the remote refuses, handed back to the session once ----
t('DS-2098 AC5 a refusal is its HTTP status or the remote\'s own reason, with no URL', [
  "error: RPC failed; HTTP 403 curl 22 The requested URL returned error: 403\nsend-pack: unexpected disconnect\nfatal: the remote end hung up unexpectedly\nEverything up-to-date",
  "fatal: unable to access 'http://u:tok@127.0.0.1:9/git/acme/widgets/': The requested URL returned error: 403",
  ' ! [remote rejected] abc -> desk-usage/x (pre-receive hook declined)\nerror: failed to push some refs to \'u\'',
  'ERROR: Permission to acme/widgets.git denied to someone.',
].map(refusalOf), ['HTTP 403', 'HTTP 403', 'pre-receive hook declined', 'permission denied']);
t('DS-2098 AC5 a push that never reached the remote is no refusal', ['fatal: unable to access \'https://x/\': Could not resolve host: x', 'spawnSync git ETIMEDOUT', '', undefined].map(refusalOf), [null, null, null, null]);
takes('exit 1');
const stopped = (extra = {}) => { const r = run({ ...remote, DESK_USAGE_KEYS: keys }, JSON.stringify({ ...input, ...extra })); return { status: r.status, err: r.stderr, out: r.stdout ? JSON.parse(r.stdout) : null }; };
const no = stopped();
const line = refusedLine(A.installer, 'hook declined');
t('DS-2098 AC5 the refused stop exits 0 and is blocked with the line to post on the PR', [no.status, no.out?.decision, no.out?.reason.split('\n').includes(line), no.err.includes('refused the push (hook declined)')], [0, 'block', true, true]);
t('DS-2098 AC5 the line posted as told reads back as the reason, for its own installer alone', [refusedReason(line, A.installer), refusedReason(`${line}\n`, A.installer), refusedReason(line, B.installer), refusedReason(`see ${line}`, A.installer), refusedReason(`${line} [x](http://y)`, A.installer)], ['hook declined', 'hook declined', null, null, null]);
t('DS-2098 AC5 a footer below the line, as a session\'s harness may add, is ignored', [refusedReason(`${line}\n\n---\n_Generated by [Claude Code](https://claude.ai/code)_`, A.installer), refusedReason(`${line}\r\n\r\nfooter`, A.installer), refusedReason(`footer\n${line}`, A.installer)], ['hook declined', 'hook declined', null]);
t('DS-2098 AC5 the stop that follows it is not blocked again', stopped({ stop_hook_active: true }).out, null);
writeFileSync(tpath, `${readFileSync(tpath, 'utf8')}${JSON.stringify(user(`Stop hook feedback:\n${no.out.reason}`, { isMeta: true }))}\n`);
t('DS-2098 AC5 nor is any later stop of that session', stopped().out, null);

// ---- cloud-env.mjs usageBlock: the setup script's part ----
const opt = join(S, 'opt');
const home = join(S, 'home');
mkdirSync(join(home, '.claude'), { recursive: true });
writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(ls)'] } }));
const block = usageBlock({ installer: A.installer, pub: A.public }).replaceAll('/opt/desk-usage', opt);
const sh = (b) => spawnSync('bash', ['-c', b], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home } });
const b1 = sh(block);
t('the block runs and says so', [b1.status, b1.stdout.trim()], [0, `desk setup: cloud usage hook for installer ${A.installer}`]);
t('it writes the hook as it is in desk', readFileSync(join(opt, 'cloud-usage-hook.mjs'), 'utf8') === readFileSync(HOOK, 'utf8').replaceAll('/opt/desk-usage', opt), true);
t('it writes the installer\'s public key only', JSON.parse(readFileSync(join(opt, 'keys', `${A.installer}.json`), 'utf8')), { installer: A.installer, public: A.public });
sh(block);
const settings = JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'));
t('it adds one user-level Stop hook, run twice, keeping the settings there', [settings.permissions, settings.hooks.Stop], [{ allow: ['Bash(ls)'] }, [{ hooks: [{ type: 'command', command: `node ${opt}/cloud-usage-hook.mjs`, timeout: 60 }] }]]);
const fresh = join(S, 'home2');
sh(block.replaceAll('$HOME', fresh));
t('with no settings file it makes one', existsSync(join(fresh, '.claude', 'settings.json')), true);
t('the block never holds the private key', block.includes(A.private.split('\n')[1]), false);

process.exit(fails ? 1 : 0);
