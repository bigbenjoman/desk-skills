// suite: desk-ui recording a park's answer from a conversation (POST /api/sessions/<id>/record, the session recording it itself, read-only after)
// layer: L2
// covers: desk/bin/desk-ui.mjs desk/bin/desk-ui-sessions.mjs
// desk-ui's server, made in this process on a throwaway HOME, DESK_HOME and DESK_CONFIG_ROOT, with a stub
// `claude` first on PATH (each message answered with a result, or the turn the `replay` file names) and
// DESK_UI_TEST_BIN pointing at a stub needs-you.mjs that records its argv and exits as ctl.json says.
// SV-3844 is parked in studia-web, and its worktree exists, so a conversation about it runs there.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const freePort = () => new Promise((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const until = async (ok, ms = 5000) => { for (let i = 0; i < ms / 25 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 25)); return ok(); };

const T = scratch('desk-ui-record-chat-');
const H = join(T, 'home');
const CFG = join(T, 'config');
const DH = join(T, 'deskhome');
const STUBS = join(T, 'bin');
const WRITES = join(T, 'writes');
const PORT = await freePort();
const TOKEN = `tok${'e5'.repeat(30)}`;

for (const k of ['CLAUDE_CONFIG_DIR', 'DESK_SUBSCRIPTION', 'DESK_AUTOPILOT_WORKER', 'DESK_CONFIG', 'DESK_REPO_DIR', 'DESK_REPO_ROOT', 'DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_BATCH', 'DESK_STATE', 'DESK_QUEUE', 'DESK_AUTOPILOT_STATE']) delete process.env[k];
Object.assign(process.env, { HOME: H, DESK_HOME: DH, DESK_CONFIG_ROOT: CFG, DESK_MACHINE: join(T, 'machine.md'), DESK_SUBSCRIPTIONS: join(T, 'subscriptions.md'),
  DESK_UI_TEST_PORT: String(PORT), DESK_UI_TEST_BIN: WRITES, DESK_UI_STUB_DIR: T, PATH: `${STUBS}:${process.env.PATH}` });
mkdirSync(CFG, { recursive: true });
writeFileSync(join(CFG, 'ui-token'), `${TOKEN}\n`, { mode: 0o600 });
writeFileSync(process.env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');
mkdirSync(join(H, '.claude'), { recursive: true });
writeFileSync(join(H, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'ben@example.com', planDisplayName: 'Max' } }));
writeFileSync(process.env.DESK_SUBSCRIPTIONS, '| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| `claude` | `default` | `~/.claude` | `default` |\n');

// studia-web, with SV-3844 parked on a question and its worktree made; its batch's next pass is NEXT.
const SLUG = 'acme__studia-web';
const ROOT = join(T, 'checkouts', SLUG);
const WT = join(T, 'checkouts', `${SLUG}-worktrees`, 'SV-3844');
mkdirSync(ROOT, { recursive: true });
mkdirSync(WT, { recursive: true });
mkdirSync(join(CFG, 'repos', SLUG), { recursive: true });
writeFileSync(join(CFG, 'repos', SLUG, 'config.md'), `## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${ROOT}\` |\n\n`
  + '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | `3000` | `3700` |\n| Autopilot worker concurrency | `2 / 3` | `2 / 3` |\n');
const QUEUE = join(DH, 'repos', SLUG, 'queue.json');
mkdirSync(dirname(QUEUE), { recursive: true });
writeFileSync(QUEUE, JSON.stringify({ version: 1, batch: 'w', concurrency: 2, tickets: { 'SV-3844': { key: 'SV-3844', state: 'parked', park: { question: 'Which colour?' } } } }));
const NEXT = new Date(Date.now() + 17 * 60e3).toISOString();
const STATE = join(H, '.desk-autopilot', SLUG);
mkdirSync(join(STATE, 'orchestrators'), { recursive: true });
writeFileSync(join(STATE, 'orchestrators', 'q.json'), JSON.stringify({ queue: QUEUE, batch: 'w', pid: process.pid, at: new Date().toISOString(), pass: new Date().toISOString(), next: NEXT }));

// ---- the stub claude: each message answered with a result, or with the turn the `replay` file names
mkdirSync(STUBS, { recursive: true });
writeFileSync(join(STUBS, 'claude'), `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync } = require('node:fs');
const dir = process.env.DESK_UI_STUB_DIR;
appendFileSync(dir + '/starts.jsonl', JSON.stringify({ pid: process.pid, cwd: process.cwd(), argv: process.argv.slice(2) }) + '\\n');
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  for (let i = buf.indexOf('\\n'); i >= 0; i = buf.indexOf('\\n')) {
    const line = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (line.type === 'control_request') process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: line.request_id } }) + '\\n');
    else if (existsSync(dir + '/replay')) process.stdout.write(readFileSync(readFileSync(dir + '/replay', 'utf8'), 'utf8'));
    else process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false }) + '\\n');
  }
});
// Asked to stop: what the 'onend' file names is written first, as a turn still finishing would.
// What 'late' names is written after it exits, by a child holding its stdout: 'exit' before the output.
process.stdin.on('end', () => {
  if (existsSync(dir + '/late')) {
    const text = readFileSync(readFileSync(dir + '/late', 'utf8'), 'utf8');
    const late = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => process.stdout.write(process.argv[1]), 300)', text], { stdio: ['ignore', 'inherit', 'ignore'] });
    appendFileSync(dir + '/lates.jsonl', JSON.stringify({ pid: late.pid }) + '\\n');
    appendFileSync(dir + '/exits.jsonl', JSON.stringify({ pid: process.pid }) + '\\n');
    process.exit(0);
  }
  if (existsSync(dir + '/onend')) process.stdout.write(readFileSync(readFileSync(dir + '/onend', 'utf8'), 'utf8'));
  setTimeout(() => { appendFileSync(dir + '/exits.jsonl', JSON.stringify({ pid: process.pid }) + '\\n'); process.exit(0); }, 150);
});
`);
chmodSync(join(STUBS, 'claude'), 0o755);
// ---- the stub needs-you.mjs record the write runs (the list it reads first is needs-you's own)
mkdirSync(WRITES, { recursive: true });
writeFileSync(join(WRITES, 'needs-you.mjs'), `import { appendFileSync, readFileSync } from 'node:fs';
const dir = process.env.DESK_UI_STUB_DIR;
let c = {};
try { c = JSON.parse(readFileSync(dir + '/ctl.json', 'utf8')); } catch {}
appendFileSync(dir + '/calls.jsonl', JSON.stringify(process.argv.slice(2)) + '\\n');
process.stdout.write(c.stdout ?? '');
process.stderr.write(c.stderr ?? '');
process.exit(c.exit ?? 0);
`);
const ctl = (o) => writeFileSync(join(T, 'ctl.json'), JSON.stringify(o));
const lines = (f) => (existsSync(join(T, f)) ? readFileSync(join(T, f), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const starts = () => lines('starts.jsonl');
const exited = (pid) => lines('exits.jsonl').some((x) => x.pid === pid);
const RECORDED = 'studia-web SV-3844: answer recorded and requeued; the next pass can spawn it.';

const UI = await import(pathToFileURL(join(BIN, 'desk-ui.mjs')).href);
const { heldFolders, registryPath } = await import(pathToFileURL(join(BIN, 'desk-ui-sessions.mjs')).href);
const opened = [];
const server = UI.makeServer({ p: PORT, log: () => {}, handoff: async (command) => { opened.push(command); return 0; }, chat: { seed: async () => [{ source: 'desk park', text: 'Which colour?' }] } });
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

const ORIGIN = `http://127.0.0.1:${PORT}`;
function call(method, path, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: PORT, method, path, agent: false, headers: { Host: `127.0.0.1:${PORT}`, ...headers } }, (res) => {
      let text = '';
      res.on('data', (d) => { text += d; });
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, json, headers: res.headers }); });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}
const ex = await call('POST', '/api/auth/exchange', { headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) });
t('the window signs in', ex.status, 200);
const auth = { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: String(ex.headers['set-cookie'] ?? '').split(';')[0], 'X-Desk-Load': ex.json?.loadToken };
const send = (method, path, body) => call(method, path, { headers: auth, body: body === undefined ? undefined : JSON.stringify(body) });
const item = async (id) => ((await send('GET', '/api/sessions')).json?.items ?? []).find((i) => i.id === id);
const record = (id, text) => send('POST', `/api/sessions/${id}/record`, { text });
const message = (id, text) => send('POST', `/api/sessions/${id}/messages`, { text });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// A conversation about SV-3844 that has had one turn, waiting for Ben: -> { id, pid }
// It starts once every earlier stub child (and a late writer one left) is gone: a process still working
// in the worktree keeps a new conversation out of it, and the copy it takes instead fails here, where
// the worktree is no git checkout.
async function talked() {
  const gone = await until(() => [...starts(), ...lines('lates.jsonl')].every((s) => !alive(s.pid)));
  if (!gone) throw new Error('an earlier conversation\'s child is still running in SV-3844\'s worktree');
  const before = starts().length;
  const r = await send('POST', '/api/sessions', { purpose: 'park', repo: SLUG, ticket: 'SV-3844' });
  if (r.status !== 201) throw new Error(`start answered ${r.status}: ${JSON.stringify(r.json)}`);
  await until(() => starts().length > before);
  const pid = starts().at(-1).pid;
  await message(r.json.id, 'Which colour does the hero want?');
  await until(async () => (await item(r.json.id))?.turns === 1);
  return { id: r.json.id, pid };
}

// ---- AC1, AC2: Record answer runs needs-you's record, and the chat turns read-only
ctl({ stdout: `${RECORDED}\n`, exit: 0 });
const c1 = await talked();
t('AC2 the conversation runs in SV-3844\'s worktree', starts().at(-1).cwd.endsWith('/acme__studia-web-worktrees/SV-3844'), true);
t('the text must be an answer', (await record(c1.id, '   ')).status, 400);
const r1 = await record(c1.id, 'Use teal, as the brand sheet says.');
t('AC1 the record answers 200 with needs-you\'s output as written', [r1.status, r1.json?.exit, r1.json?.stdout], [200, 0, `${RECORDED}\n`]);
t('AC1 it ran needs-you.mjs record with the answer as one argument, as the resume a park offers', lines('calls.jsonl').at(-1), ['record', 'studia-web', 'SV-3844', 'resume', 'Use teal, as the brand sheet says.']);
t('AC1 AC2 it answers what it recorded, by Ben, with the next pass', [r1.json?.recorded?.by, r1.json?.recorded?.line, r1.json?.recorded?.resumesAt], ['you', RECORDED, NEXT]);
const i1 = await item(c1.id);
t('AC2 the conversation is recorded and ended', [i1?.state, i1?.recorded?.by, i1?.recorded?.resumesAt], ['ended', 'you', NEXT]);
t('AC2 its child is stopped, so the folder is the worker\'s', await until(() => exited(c1.pid)), true);
t('AC2 and no conversation holds the worktree', heldFolders(registryPath(H)).filter((h) => h.cwd === WT), []);
const m1 = await message(c1.id, 'One more thing');
t('AC2 the server refuses any further message', [m1.status, m1.json?.error?.code], [409, 'read_only']);
t('AC2 and refuses to hand it off', (await send('POST', `/api/sessions/${c1.id}/handoff`, { target: 'terminal' })).json?.error?.code, 'read_only');
t('AC2 and refuses to record again', (await record(c1.id, 'again')).json?.error?.code, 'read_only');
const audit = readFileSync(join(H, '.desk-autopilot', 'ui', 'audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.route === `/api/sessions/${c1.id}/record`);
t('AC1 the record is audited with the text redacted', audit.map((l) => [l.argv, l.exit, l.id]), [[['needs-you.mjs', 'record', 'studia-web', 'SV-3844', 'resume', '<redacted>'], 0, c1.id]]);

// ---- AC6: a refused record leaves the chat live
ctl({ stderr: 'needs-you: SV-3844 is not parked any more, so nothing was recorded.\n', exit: 11 });
const c6 = await talked();
const r6 = await record(c6.id, 'Use teal.');
t('AC6 a refusal (exit 11) is 409 with its words as written', [r6.status, r6.json?.exit, r6.json?.stderr, r6.json?.recorded ?? null], [409, 11, 'needs-you: SV-3844 is not parked any more, so nothing was recorded.\n', null]);
const i6 = await item(c6.id);
t('AC6 the chat stays live', [i6?.state, i6?.recorded], ['waiting', null]);
const m6 = await message(c6.id, 'Then what now?');
t('AC6 and takes the next message', m6.status, 202);
await until(async () => (await item(c6.id))?.turns === 2);
await send('DELETE', `/api/sessions/${c6.id}`);
await until(() => exited(c6.pid));

// ---- AC1: an answer is to the question the chat started on: a ticket parked again on another is not answered
const parked = (question) => writeFileSync(QUEUE, JSON.stringify({ version: 1, batch: 'w', concurrency: 2, tickets: { 'SV-3844': { key: 'SV-3844', state: 'parked', park: { question } } } }));
const cq = await talked();
parked('Which size?');
const callsBefore = lines('calls.jsonl').length;
const rq = await record(cq.id, 'Use teal.');
t('AC1 a record after the ticket parked on a different question is refused, and needs-you is not run', [rq.status, rq.json?.error?.code, lines('calls.jsonl').length - callsBefore], [409, 'park', 0]);
t('AC1 and the chat stays live', [(await item(cq.id))?.state, (await item(cq.id))?.recorded], ['waiting', null]);
writeFileSync(QUEUE, JSON.stringify({ version: 1, batch: 'w', concurrency: 2, tickets: { 'SV-3844': { key: 'SV-3844', state: 'running' } } }));
const rr = await record(cq.id, 'Use teal.');
t('AC1 so is one after the ticket left its park, so the draft answers nothing that came after it', [rr.status, rr.json?.error?.code, lines('calls.jsonl').length - callsBefore], [409, 'park', 0]);
// A Start sheet that read the plan while SV-3844 was parked starts a park conversation after it resumed:
// it is refused, so no conversation about a park keeps no question and records to whatever comes next.
const startsBefore = starts().length;
const listedBefore = ((await send('GET', '/api/sessions')).json?.items ?? []).length;
const rs = await send('POST', '/api/sessions', { purpose: 'park', repo: SLUG, ticket: 'SV-3844' });
t('AC1 a park conversation started once its ticket has resumed is refused 409 park', [rs.status, rs.json?.error?.code], [409, 'park']);
t('AC1 and nothing starts', [starts().length - startsBefore, ((await send('GET', '/api/sessions')).json?.items ?? []).length - listedBefore], [0, 0]);
parked('Which colour?');
// One that somehow kept no question (an entry saved before questions were kept) records nothing, parked or not.
server.sessions.find(cq.id).park = null;
const rn = await record(cq.id, 'Use teal.');
t('AC1 a park conversation with no question kept is refused 409 park, and needs-you is not run', [rn.status, rn.json?.error?.code, lines('calls.jsonl').length - callsBefore], [409, 'park', 0]);
await send('DELETE', `/api/sessions/${cq.id}`);
await until(() => exited(cq.pid));

// ---- AC3, AC4: the session runs the record itself
const turn = (tool) => [
  { type: 'assistant', message: { id: 'msg_1', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: "node ~/.claude/desk/bin/needs-you.mjs record studia-web SV-3844 answer 'Use teal.'" } }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', is_error: tool.error, content: tool.out }] } },
  { type: 'assistant', message: { id: 'msg_2', content: [{ type: 'text', text: 'Recorded.' }] } },
  { type: 'result', subtype: 'success', is_error: false },
].map((l) => JSON.stringify(l)).join('\n') + '\n';
writeFileSync(join(T, 'failed.jsonl'), turn({ error: true, out: 'needs-you: refused (exit 11)' }));
writeFileSync(join(T, 'took.jsonl'), turn({ error: false, out: RECORDED }));
const c3 = await talked();
writeFileSync(join(T, 'replay'), join(T, 'failed.jsonl'));
await message(c3.id, 'Record it yourself.');
await until(async () => (await item(c3.id))?.turns === 2);
t('AC3 a record the session ran that failed leaves the chat live', [(await item(c3.id))?.state, (await item(c3.id))?.recorded], ['waiting', null]);
writeFileSync(join(T, 'replay'), join(T, 'took.jsonl'));
await message(c3.id, 'Try again.');
await until(async () => (await item(c3.id))?.state === 'ended');
const i3 = await item(c3.id);
t('AC3 one that took turns the chat read-only once its turn ends', [i3?.state, i3?.recorded?.by], ['ended', 'session']);
t('AC4 it keeps the record line', [i3?.recorded?.line, i3?.recorded?.message], [RECORDED, null]);
t('AC4 and when the worker resumes', await until(async () => (await item(c3.id))?.recorded?.resumesAt === NEXT), true);
t('AC3 its child is stopped', await until(() => exited(c3.pid)), true);
t('AC3 the server refuses any further message', (await message(c3.id, 'And now?')).json?.error?.code, 'read_only');
t('the record route itself was not run for it', lines('calls.jsonl').length, 2);
ctl({ stdout: `${RECORDED}\n`, exit: 0 });

// ---- AC3: a session that recorded its answer and was then stopped ends too
const openTurn = turn({ error: false, out: RECORDED }).split('\n').filter((l) => l && !l.includes('"type":"result"')).join('\n') + '\n';
writeFileSync(join(T, 'open.jsonl'), openTurn);
rmSync(join(T, 'replay'));
const cs = await talked();
writeFileSync(join(T, 'replay'), join(T, 'open.jsonl'));
await message(cs.id, 'Record it yourself.');
await until(async () => (await item(cs.id))?.recorded != null);
const stop = await send('POST', `/api/sessions/${cs.id}/interrupt`, {});
t('AC3 the recorded turn can be stopped', stop.status, 202);
t('AC3 once stopped with no result, it ends and its child stops', [await until(async () => (await item(cs.id))?.state === 'ended'), await until(() => exited(cs.pid))], [true, true]);

// ---- AC3: once the session records its answer, no further tool call is allowed through the relay
const { ask: relayAsk } = await import(pathToFileURL(join(BIN, 'desk-ui-approve.mjs')).href);
const behaviour = async (a) => { try { return JSON.parse(await a.answer).behavior; } catch { return null; } };
rmSync(join(T, 'replay'));
const cp = await talked();
const sp = starts().find((s) => s.pid === cp.pid);
const penv = JSON.parse(sp.argv[sp.argv.indexOf('--mcp-config') + 1]).mcpServers.desk_ui.env;
const relay = { socket: penv.DESK_UI_APPROVE_SOCKET, id: penv.DESK_UI_APPROVE_ID, token: penv.DESK_UI_APPROVE_TOKEN };
const pending = relayAsk(relay, { tool: 'Write', input: { file_path: 'a.txt' }, toolUseId: 'toolu_P' });
let settled = false;
pending.answer.then(() => { settled = true; });
await new Promise((r) => setTimeout(r, 300));
t('AC3 before it records, a call is asked about and waits for Ben', settled, false);
writeFileSync(join(T, 'replay'), join(T, 'open.jsonl'));
await message(cp.id, 'Record it yourself.');
await until(async () => (await item(cp.id))?.recorded != null);
t('AC3 a card still waiting when the session records is withdrawn, so its call is denied', await behaviour(pending), 'deny');
t('AC3 a call asked about after it records is denied', await behaviour(relayAsk(relay, { tool: 'Write', input: { file_path: 'b.txt' }, toolUseId: 'toolu_Q' })), 'deny');
t('AC3 and an answer to a card is refused as read-only', (await send('POST', `/api/sessions/${cp.id}/permission`, { requestId: 'abcdef0123456789', decision: 'allow' })).json?.error?.code, 'read_only');
await send('POST', `/api/sessions/${cp.id}/interrupt`, {});
await until(() => exited(cp.pid));

// ---- AC3: a hand-off whose stopping turn records the answer does not open Terminal
writeFileSync(join(T, 'quiet.jsonl'), '');
rmSync(join(T, 'replay'));
const ch = await talked();
writeFileSync(join(T, 'replay'), join(T, 'quiet.jsonl'));
await message(ch.id, 'Record it yourself.');
writeFileSync(join(T, 'onend'), join(T, 'open.jsonl'));
const before = opened.length;
const hr = await send('POST', `/api/sessions/${ch.id}/handoff`, { target: 'terminal' });
rmSync(join(T, 'onend'));
t('AC3 a hand-off whose turn records the answer as it stops is refused as read-only', [hr.status, hr.json?.error?.code], [409, 'read_only']);
t('AC3 and Terminal is not opened', opened.length, before);
const ih = await item(ch.id);
t('AC3 the conversation is recorded by the session and ended, not handed off', [ih?.state, ih?.recorded?.by, ih?.handedOffAt ?? null], ['ended', 'session', null]);

// ---- AC3: the same when the record line is read only after the child has exited
rmSync(join(T, 'replay'));
const cx = await talked();
writeFileSync(join(T, 'replay'), join(T, 'quiet.jsonl'));
await message(cx.id, 'Record it yourself.');
writeFileSync(join(T, 'late'), join(T, 'open.jsonl'));
const beforeLate = opened.length;
const hx = await send('POST', `/api/sessions/${cx.id}/handoff`, { target: 'terminal' });
rmSync(join(T, 'late'));
t('AC3 a record read after the child exits still refuses the hand-off, and Terminal is not opened', [hx.status, hx.json?.error?.code, opened.length - beforeLate], [409, 'read_only', 0]);
t('AC3 and the conversation is recorded by the session and ended', [(await item(cx.id))?.state, (await item(cx.id))?.recorded?.by, (await item(cx.id))?.handedOffAt ?? null], ['ended', 'session', null]);

// ---- AC3: a session's record of a 2,000-character answer is seen, though the card's copy is clipped
const LONG = 'teal '.repeat(400).trim();
const longTurn = turn({ error: false, out: RECORDED }).replace("answer 'Use teal.'", `answer '${LONG}'`);
writeFileSync(join(T, 'long.jsonl'), longTurn);
rmSync(join(T, 'replay'));
const cl = await talked();
writeFileSync(join(T, 'replay'), join(T, 'long.jsonl'));
await message(cl.id, 'Record it yourself.');
t('AC3 a long answer the session recorded turns the chat read-only', await until(async () => (await item(cl.id))?.state === 'ended'), true);

// ---- AC1 AC2: a batch a live session runs is requeued by that session, so the chat names its message
const MSG = 'MESSAGE studia-web-loop: SV-3844 was answered through desk-needs-you: requeue it (node ~/.claude/desk/bin/queue.mjs requeue SV-3844).';
ctl({ stdout: `studia-web SV-3844: answer recorded; not requeued, because a live session runs studia-web: message it to requeue SV-3844.\n${MSG}\n`, exit: 0 });
rmSync(join(T, 'replay'));
const cm = await talked();
const rm = await record(cm.id, 'Use teal.');
t('AC2 a record a live batch session must requeue keeps its MESSAGE line, and names no time', [rm.status, rm.json?.recorded?.message, rm.json?.recorded?.resumesAt], [200, MSG, null]);
t('AC2 its record line leaves the MESSAGE line out', rm.json?.recorded?.line, 'studia-web SV-3844: answer recorded; not requeued, because a live session runs studia-web: message it to requeue SV-3844.');

// ---- AC3: only a command that is needs-you's record alone counts as the session recording it
const { recordOf } = await import(pathToFileURL(join(BIN, 'desk-ui-sessions.mjs')).href);
const REC = "node ~/.claude/desk/bin/needs-you.mjs record studia-web SV-3844 answer 'Use teal; not red.'";
t('a bare record is one', recordOf(REC), ['studia-web', 'SV-3844']);
t('so is one with its stderr joined to its output', recordOf(`${REC} 2>&1`), ['studia-web', 'SV-3844']);
t('a quoted key is unquoted', recordOf("needs-you.mjs record studia-web 'SV-3844' resume x"), ['studia-web', 'SV-3844']);
for (const [why, cmd] of [['piped into tail, whose exit hides a refusal', `${REC} 2>&1 | tail -5`], ['with || true', `${REC} || true`],
  ['followed by another command', `${REC}; echo done`], ['backgrounded', `${REC} &`], ['only echoed', `echo ${REC}`],
  ['in a substitution', `x=$(${REC})`], ['in a heredoc', `cat <<EOF\n${REC}\nEOF`], ['after cd', `cd /tmp && ${REC}`]]) {
  t(`a record ${why} is not one`, recordOf(cmd), null);
}

server.sessions.stop();
server.closeAllConnections();
server.close();
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
