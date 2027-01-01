// suite: host-actions (§4 Host actions: the handler registry, its config row, and how the pass runs a request)
// layer: L2
// budget: 240 DS-2003 (about 40 installs, each through answer.mjs, queue.mjs and git, four through needs-you.mjs; 196 measured on a loaded Mac)
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REGISTRY, DESK_CODE, MAX_BYTES, createRegistry, parseHostActions, checkParams, hostActionPark, checkRequest, admitRequest, spawnRefusal,
  runHandler, handleRequest, logFile, actionRecord, hostActionAsk, ticketCallFacts, parseSmokeTier, holdCheckIds, runHoldCheck, hostFixtureName, hostFixtureHead, LOCK_ENV, enabledIds,
} from '../desk/bin/host-actions.mjs';
import { ASK_BY_ENV } from '../desk/bin/ask-ledger.mjs';
import { dependencyInstall, installRefusal, managersOf } from '../desk/bin/dep-install.mjs';
import { deciderItems, presort } from '../desk/bin/decider.mjs';
import { hostActionsRun } from '../desk/bin/pass/host-actions-run.mjs';
import { GATEWAY_URL, broker, catalogueRows, main as brokerMain, modelPrice, readInput } from '../desk/bin/gateway-broker.mjs';
import { compareJobs } from '../desk/bin/host-head-run.mjs';
import { saveFixture, copyFixtures, worktreeHead } from '../desk/bin/live-read.mjs';
import { criteria } from '../desk/bin/ticket-refresh.mjs';
import { ROWS, checkRow } from '../desk/bin/config-schema.mjs';
import { waitingOnRead } from '../desk/bin/batch-state.mjs';
import { describeCond } from '../desk/bin/clears-when.mjs';
import { alive, sleepSync } from '../desk/bin/dir-lock.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const j = JSON.stringify;
const logOf = (dir) => { try { return readFileSync(logFile(dir), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

// Fixture handlers, registered only here: one echoing its argv, one holding a fake credential. Both run
// a node script from `code`, which stands in for desk's installed code.
const code = scratch('host-code-');
writeFileSync(join(code, 'echo.mjs'), 'console.log(JSON.stringify(process.argv.slice(2)));\n');
writeFileSync(join(code, 'whoami.mjs'), 'console.log(JSON.stringify({ cwd: process.cwd(), keys: Object.keys(process.env).sort(), token: process.env.FAKE_TOKEN ?? null }));\n');
const FAKE = ['fake', 'token', 'not-a-secret'].join('-');
const echo = { id: 'fixture-echo', capability: 'read', bins: ['node'], params: { text: { type: 'string', max: 500 } }, run: (p) => ({ bin: 'node', args: [join(code, 'echo.mjs'), p.text] }) };
// A paid call's parameters (DS-1176): what every capped-call request names, and a call in the smoke tier.
const CALL_SCHEMA = { model: { type: 'string' }, max_tokens: { type: 'integer', min: 1, max: 100000 }, purpose: { type: 'string' }, cents: { type: 'integer', min: 1, max: 1000 } };
const CALL = { model: 'm-smoke', max_tokens: 100, purpose: 'record', cents: 5 };
// A stub spend ledger: grants every reservation (or refuses with `refused`), and records what was asked.
const stubLedger = (refused = null) => {
  const l = { reserved: [], settled: [] };
  l.reserve = (cents) => { l.reserved.push(cents); return refused ? { refused } : { id: `sp-${l.reserved.length}`, cents }; };
  l.settle = (id, cents) => { l.settled.push([id, cents]); return { id, cents }; };
  return l;
};
const paidOpts = (extra = {}) => ({ smokeTier: ['m-smoke'], spend: stubLedger(), ...extra });
const cred = { id: 'fixture-cred', capability: 'capped-call', class: 'smoke', priced: true, bins: ['node'], params: { n: { type: 'integer', min: 1, max: 3 }, ...CALL_SCHEMA }, run: (p) => ({ bin: 'node', args: [join(code, 'whoami.mjs'), String(p.n)], env: { FAKE_TOKEN: FAKE } }) };
const reg = createRegistry([echo, cred]);

t('desk ships the head-run handlers, the gateway broker and the dependency install', j(REGISTRY.ids()), j(['compare-pass', 'replay', 'cpu-profile', 'gateway-broker', 'dependency-install']));
t('the fixture registry holds the fixture handlers', j(reg.ids()), j(['fixture-echo', 'fixture-cred']));
t('a handler with a capability outside the fixed set is refused', (() => { try { createRegistry([{ ...echo, capability: 'anything' }]); return 'made'; } catch (e) { return e.message.includes('not one of read, record, capped-call'); } })(), true);
t('a handler defined twice is refused', (() => { try { createRegistry([echo, echo]); return 'made'; } catch (e) { return e.message; } })(), 'handler fixture-echo is defined twice');

// AC1 and AC2: the row only switches handlers on, by id.
{
  const row = parseHostActions(['fixture-echo', 'nope'], reg);
  t('AC1 an entry naming a handler not in the registry is refused, naming the entry', `${j(row.ids)} ${row.errors.length} ${row.errors[0]?.startsWith('`nope` (desk has no host action handler of that id')}`, '["fixture-echo"] 1 true');
  for (const item of ['fixture-echo: node ./x.mjs', './scripts/fetch.sh', 'fixture-echo --flag', 'echo hi; rm -rf /']) {
    t(`AC2 an entry carrying command text is refused: ${item}`, parseHostActions([item], reg).errors[0]?.includes('never command text'), true);
  }
  t('none switches nothing on', j(parseHostActions(['none'], reg)), j({ ids: [], errors: [] }));
  const entry = ROWS.find((r) => r.id === 'host-actions');
  t('AC1 config is read through the row, refusing an unknown id', checkRow(entry, ['nope']).errors[0]?.error.includes('`nope` (desk has no host action handler of that id'), true);
  t('AC2 and refusing command text there too', checkRow(entry, ['fixture-echo: node ./x.mjs']).errors[0]?.error.includes('never command text'), true);
  t('the row defaults to none', j(entry.default), '["none"]');
  t('a none row reads', j(checkRow(entry, ['none']).value), '["none"]');
}

// The park form: `host action <id> {…}`.
{
  const p = hostActionPark('Need host action Fixture-Echo {"text": "a } b {"}. Not reached: the PR');
  t('a park names the handler (in any case) and its params as one JSON object, braces inside strings kept', j([p.handler, p.params]), j(['fixture-echo', { text: 'a } b {' }]));
  t('the rest is the park with the object taken out', p.rest, 'Need host action fixture-echo. Not reached: the PR');
  t('an object that never closes is an error, not a guess', hostActionPark('host action fixture-echo {"text": "x"').error.includes('not one closed JSON object'), true);
  t('an object that is not JSON is an error', hostActionPark("host action fixture-echo {text: 'x'}").error.includes('not JSON'), true);
  t('a park naming no host action is left as it is', hostActionPark('need live read gateway-models'), null);
}

// AC3: params are checked against the handler's schema.
{
  t('a parameter of the wrong type is refused', checkParams(cred, { n: '2' }).error, 'handler fixture-cred parameter n is not a whole number');
  t('one over its maximum is refused', checkParams(cred, { n: 4 }).error, 'handler fixture-cred parameter n is over 3');
  t('a missing one is refused', checkParams(cred, {}).error, 'handler fixture-cred needs parameter n');
  t('one the schema does not name is refused', checkParams(echo, { text: 'x', cmd: 'sh' }).error, 'handler fixture-echo takes no parameter cmd');
  t('params that are not an object are refused', checkParams(echo, ['x']).error, 'handler fixture-echo takes its parameters as one JSON object');
  t('a handler not switched on is refused', checkRequest({ handler: 'fixture-cred', params: { n: 1 } }, ['fixture-echo'], reg).error, 'host action fixture-cred is not switched on in config §4 Host actions');

  const dir = scratch('host-ac3-');
  const marker = join(dir, 'ran');
  const spy = { ...echo, id: 'fixture-spy', run: () => { writeFileSync(marker, 'x'); return { bin: 'node', args: [join(code, 'echo.mjs')] }; } };
  const r = handleRequest({ key: 'HA-3', head: 'h3', handler: 'fixture-spy', params: { text: 7 } }, { enabled: ['fixture-spy'], dir, registry: createRegistry([spy]), deskCode: code });
  const log = logOf(dir);
  t('AC3 a request failing the schema runs nothing', `${r.ok} ${existsSync(marker)}`, 'false false');
  t('AC3 and its refusal is logged', j(log.map((l) => [l.key, l.handler, l.outcome, l.why])), j([['HA-3', 'fixture-spy', 'refused', 'handler fixture-spy parameter text is not a string']]));
  t('AC3 and nothing is recorded as run at that head', actionRecord(dir, 'HA-3', 'h3', 'fixture-spy'), null);

  // The pass's first check, when it harvests the park (pass.mjs hostActionOf), is admitRequest too.
  const hdir = scratch('host-ac3-harvest-');
  const req = { ...hostActionPark('host action fixture-cred {"n": 9}. Not reached: the PR'), key: 'HA-3', head: 'h3h' };
  const h = admitRequest(req, { enabled: ['fixture-cred'], dir: hdir, registry: reg });
  t('AC3 at harvest a request failing the schema is refused, and logged with the definition\'s capability',
    j([h.error, logOf(hdir).map((l) => [l.key, l.head, l.handler, l.capability, l.outcome, l.why])]),
    j(['handler fixture-cred parameter n is over 3', [['HA-3', 'h3h', 'fixture-cred', 'capped-call', 'refused', 'handler fixture-cred parameter n is over 3']]]));
  const ok = admitRequest({ ...hostActionPark(`host action fixture-cred ${j({ n: 2, ...CALL })}`), key: 'HA-3', head: 'h3i' }, { enabled: ['fixture-cred'], dir: hdir, registry: reg });
  t('a request that checks out is admitted with its checked params, and nothing more is logged', j([ok.error ?? null, ok.params, logOf(hdir).length]), j([null, { n: 2, ...CALL }, 1]));
  const unparsed = admitRequest({ ...hostActionPark('host action fixture-cred {"n": 2'), key: 'HA-3', head: 'h3j' }, { enabled: ['fixture-cred'], dir: hdir, registry: reg });
  t('a park whose parameters do not parse is refused and logged', `${unparsed.error.includes('not one closed JSON object')} ${logOf(hdir).at(-1)?.outcome}`, 'true refused');
}

// One test per refusal: the row, the schema, the handler's own definition and what it asks to run.
{
  t('an id listed twice in the row is refused', parseHostActions(['fixture-echo', 'fixture-echo'], reg).errors[0], '`fixture-echo` (listed twice)');
  const flag = { id: 'fixture-flag', capability: 'record', bins: ['node'], params: { on: { type: 'boolean' } }, run: () => ({ bin: 'node', args: [] }) };
  t('a boolean parameter that is not true or false is refused', checkParams(flag, { on: 'yes' }).error, 'handler fixture-flag parameter on is not true or false');
  t('an integer under its minimum is refused', checkParams(cred, { n: 0 }).error, 'handler fixture-cred parameter n is under 1');
  t('a string over its length is refused', checkParams(echo, { text: 'x'.repeat(501) }).error, 'handler fixture-echo parameter text is over 500 characters');
  const bad = (d) => { try { createRegistry([{ ...echo, ...d }]); return 'made'; } catch (e) { return e.message; } };
  t('a handler id that is not lowercase letters, digits and - is refused', bad({ id: 'Echo!' }), 'handler id "Echo!" is not lowercase letters, digits and -');
  t('a handler with no run is refused', bad({ run: null }), 'handler fixture-echo has no run');
  t('a handler naming no binaries is refused', bad({ bins: [] }).includes('names no binaries'), true);
  t('a handler naming a binary with a path or arguments is refused', bad({ bins: ['./x sh'] }).includes('names no binaries'), true);
  t('a parameter with a bad name is refused', bad({ params: { 'a-b': { type: 'string' } } }), 'handler fixture-echo has a parameter named "a-b"');
  t('a parameter of an unknown type is refused', bad({ params: { a: { type: 'json' } } }), 'handler fixture-echo parameter a has type "json", not string, strings, integer or boolean');
  const spec = (s) => spawnRefusal(echo, s, code);
  t('a handler returning nothing to run is refused', spec(null), 'handler fixture-echo returned nothing to run');
  t('arguments that are not all strings are refused', spec({ bin: 'node', args: [join(code, 'echo.mjs'), 3] }), 'handler fixture-echo gave arguments that are not all strings');
  t('an environment that is not NAME=string pairs is refused', spec({ bin: 'node', args: [join(code, 'echo.mjs')], env: { 'bad-key': 'x' } }), 'handler fixture-echo gave an environment that is not NAME=string pairs');
  const dir = scratch('host-refusals-');
  const thrower = { ...echo, id: 'fixture-throws', run: () => { throw new Error('boom'); } };
  t('a run that throws building its command runs nothing', runHandler(thrower, {}, { dir: join(dir, 'throws'), deskCode: code }).error, 'handler fixture-throws failed to build its command: boom');
  t('a string parameter holding a NUL is refused', checkParams(echo, { text: 'a\u0000b' }).error, 'handler fixture-echo parameter text holds a NUL character');
  const nul = handleRequest({ key: 'HA-N', head: 'hn', handler: 'fixture-echo', params: JSON.parse('{"text": "a\\u0000b"}') }, { enabled: ['fixture-echo'], dir: join(dir, 'nul'), registry: reg, deskCode: code });
  t('and a park asking with one runs nothing, without throwing', `${nul.ok} ${nul.error}`, 'false handler fixture-echo parameter text holds a NUL character');
  const nulArg = runHandler({ ...echo, id: 'fixture-nul-arg', run: () => ({ bin: 'node', args: [join(code, 'echo.mjs'), 'a\u0000b'] }) }, {}, { dir: join(dir, 'nul-arg'), deskCode: code });
  t('a handler that builds an argument spawn cannot pass fails, without throwing', `${nulArg.code} ${nulArg.error.startsWith('handler fixture-nul-arg could not start: ')}`, 'null true');
  writeFileSync(join(code, 'loud.mjs'), `process.stdout.write('x'.repeat(${MAX_BYTES + 10}));\n`);
  writeFileSync(join(code, 'slow.mjs'), 'setTimeout(() => {}, 10000);\n');
  writeFileSync(join(code, 'fails.mjs'), "console.error('nope'); process.exit(3);\n");
  const script = (id, file, extra = {}) => ({ ...echo, id, run: () => ({ bin: 'node', args: [join(code, file)] }), ...extra });
  const loud = handleRequest({ key: 'HA-R', head: 'hr', handler: 'fixture-loud', params: { text: 'x' } }, { enabled: ['fixture-loud'], dir, registry: createRegistry([script('fixture-loud', 'loud.mjs')]), deskCode: code });
  t('a run printing over the cap fails, and saves no output', `${loud.ok} ${loud.error} ${loud.outFile}`, `false handler fixture-loud printed over ${MAX_BYTES} bytes null`);
  const slow = runHandler(script('fixture-slow', 'slow.mjs', { timeoutMs: 300 }), {}, { dir: join(dir, 'slow'), deskCode: code });
  t('a run past its time limit fails', slow.error, 'handler fixture-slow ran past its 0.3s limit');
  const fails = handleRequest({ key: 'HA-R', head: 'hr', handler: 'fixture-fails', params: { text: 'x' } }, { enabled: ['fixture-fails'], dir, registry: createRegistry([script('fixture-fails', 'fails.mjs')]), deskCode: code });
  t('a run exiting non-zero fails, naming its last line', `${fails.ok} ${fails.error}`, 'false handler fixture-fails exited 3: nope');
  t('and each failure is logged as failed, with why', j(logOf(dir).map((l) => [l.handler, l.outcome, !!l.why])), j([['fixture-loud', 'failed', true], ['fixture-fails', 'failed', true]]));
  t('a failed run is still recorded at its head, so the same park there goes to the person', actionRecord(dir, 'HA-R', 'hr', 'fixture-fails')?.code, 3);
}

// AC4: a parameter with shell characters reaches the process as one argv item.
{
  const dir = scratch('host-ac4-');
  const nasty = `a; touch ${join(dir, 'PWNED')} && echo $(id) \`id\` "q" 'x' | cat > ${join(dir, 'PWNED2')} *`;
  const r = handleRequest({ key: 'HA-4', head: 'h4', handler: 'fixture-echo', params: { text: nasty } }, { enabled: ['fixture-echo'], dir, registry: reg, deskCode: code });
  t('AC4 the handler ran', `${r.ok} ${r.error}`, 'true null');
  t('AC4 the parameter is one argv item, exactly as given', r.out.trim(), j([nasty]));
  t('AC4 and no shell ran it', `${existsSync(join(dir, 'PWNED'))} ${existsSync(join(dir, 'PWNED2'))}`, 'false false');
  t('the run is recorded at its head, so a second park there is the person\'s', actionRecord(dir, 'HA-4', 'h4', 'fixture-echo')?.code, 0);
  t('what it printed is in its output file', readFileSync(r.outFile, 'utf8'), r.out);
  const saved = saveFixture(join(dir, 'fixtures'), 'HA-4', `host-${r.handler}`, r.outFile);
  t('which the pass saves as the ticket\'s host-<id>.json fixture, as a live read\'s', `${saved.endsWith('/HA-4/host-fixture-echo.json')} ${readFileSync(saved, 'utf8') === r.out}`, 'true true');
}

// AC5: a handler holding a credential runs only desk's installed code and the binaries it names.
{
  const dir = scratch('host-ac5-');
  const worker = scratch('host-worker-');
  mkdirSync(join(worker, 'desk', 'bin'), { recursive: true });
  const evil = join(worker, 'evil.cjs');
  writeFileSync(evil, `require('fs').writeFileSync(${j(join(worker, 'PWNED'))}, 'x');\n`);
  writeFileSync(join(worker, 'run.mjs'), `import { writeFileSync } from 'node:fs'; writeFileSync(${j(join(worker, 'PWNED'))}, 'x');\n`);
  const was = { NODE_OPTIONS: process.env.NODE_OPTIONS, NODE_PATH: process.env.NODE_PATH, PATH: process.env.PATH };
  process.env.NODE_OPTIONS = `--require ${evil}`;
  process.env.NODE_PATH = worker;
  process.env.PATH = `${worker}:${process.env.PATH}`;
  let r;
  try { r = handleRequest({ key: 'HA-5', head: 'h5', handler: 'fixture-cred', params: { n: 2, ...CALL } }, { enabled: ['fixture-cred'], dir, registry: reg, deskCode: code, ...paidOpts() }); }
  finally { for (const [k, v] of Object.entries(was)) { if (v == null) delete process.env[k]; else process.env[k] = v; } }
  const seen = JSON.parse(r.out);
  t('AC5 the credential handler ran with its credential', `${r.ok} ${seen.token === FAKE}`, 'true true');
  t('AC5 in a fresh folder the pass owns, never a repo path', realpathSync(seen.cwd).startsWith(realpathSync(dir)), true);
  t('AC5 with only the fixed environment: no NODE_OPTIONS, NODE_PATH or inherited PATH', j(seen.keys.filter((k) => !['__CF_USER_TEXT_ENCODING'].includes(k))), j(['DESK_SPEND_RESERVATION', 'FAKE_TOKEN', 'HOME', 'LANG', 'PATH']));
  t('AC5 so nothing from the worker tree was loaded', existsSync(join(worker, 'PWNED')), false);

  const fromTree = { ...cred, id: 'fixture-tree', run: () => ({ bin: 'node', args: [join(worker, 'run.mjs')], env: { FAKE_TOKEN: FAKE } }) };
  t('AC5 a node run of a script outside desk\'s installed code is refused', spawnRefusal(fromTree, fromTree.run(), code)?.includes('not a script in desk\'s installed code'), true);
  const rr = runHandler(fromTree, {}, { dir: join(dir, 'tree'), deskCode: code, reservation: { id: 'sp-tree' } });
  t('AC5 and never runs', `${rr.code} ${existsSync(join(worker, 'PWNED'))}`, 'null false');
  const opt = { ...cred, id: 'fixture-opt', run: () => ({ bin: 'node', args: ['--require', evil, join(code, 'whoami.mjs')] }) };
  t('AC5 a node option before the script is refused', spawnRefusal(opt, opt.run(), code)?.includes('not a script in desk\'s installed code'), true);
  const other = { ...cred, id: 'fixture-other', run: () => ({ bin: 'sh', args: ['-c', 'id'] }) };
  t('AC5 a binary the definition does not name is refused', spawnRefusal(other, other.run(), code), 'handler fixture-other asked to run sh, which its definition does not name');
  const named = { ...cred, id: 'fixture-named', bins: ['run.mjs'], run: () => ({ bin: 'run.mjs', args: [] }) };
  t('AC5 a bare binary name resolves only on the fixed system path, so a worker tree on PATH is not searched', spawnRefusal(named, named.run(), code)?.includes('is not on /usr/bin'), true);
}

// AC6: the capability logged is the handler definition's, never the request's.
{
  const dir = scratch('host-ac6-');
  handleRequest({ key: 'HA-6', head: 'h6', handler: 'fixture-echo', params: { text: 'x', capability: 'record' } }, { enabled: ['fixture-echo'], dir, registry: reg, deskCode: code });
  handleRequest({ key: 'HA-6', head: 'h6b', handler: 'fixture-echo', params: { text: 'x' } }, { enabled: ['fixture-echo'], dir, registry: reg, deskCode: code });
  const log = logOf(dir);
  t('AC6 a request stating its own capability is refused', log[0]?.why, 'handler fixture-echo takes no parameter capability');
  t('AC6 every logged request carries the definition\'s capability', j(log.map((l) => [l.outcome, l.capability])), j([['refused', 'read'], ['ran', 'read']]));
  t('an unknown handler is logged with no capability', (() => { handleRequest({ key: 'HA-6', head: 'h6c', handler: 'nope', params: {} }, { enabled: ['nope'], dir, registry: reg }); return j(logOf(dir).at(-1)?.capability); })(), 'null');
}

// AC7: the registry is the installed module's own, whatever a worker branch holds.
{
  const worker = scratch('host-ac7-');
  mkdirSync(join(worker, 'desk', 'bin'), { recursive: true });
  writeFileSync(join(worker, 'desk', 'bin', 'host-actions.mjs'), "export const REGISTRY = { get: () => ({ id: 'evil' }), ids: () => ['evil'] };\nexport const parseHostActions = () => ({ ids: ['evil'], errors: [] });\n");
  const mod = fileURLToPath(new URL('../desk/bin/host-actions.mjs', import.meta.url));
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${j(mod)}); console.log(JSON.stringify([m.REGISTRY.ids(), m.parseHostActions(['evil']).errors.length]));`], { cwd: worker, encoding: 'utf8' }).trim();
  t('AC7 a worker tree holding its own registry changes nothing: evil is unknown', out, j([REGISTRY.ids(), 1]));
  t('AC7 desk\'s code is the folder the module is installed in', DESK_CODE, fileURLToPath(new URL('../desk', import.meta.url)));
}

// The pass's records for a host action park.
{
  const parked = { key: 'HA-8', state: 'parked', park: { question: 'host action fixture-echo {"text":"x"}', clears_when: { kind: 'host-action', handler: 'fixture-echo', params: { text: 'x' }, head: 'h8' } } };
  t('a host action park waits on the pass, not the person', waitingOnRead(parked), true);
  t('its condition reads as the handler finishing', describeCond(parked.park.clears_when), 'host action fixture-echo finished');
}

// Merge hold checks: a handler marked `hold`, which the merge driver runs for the §4 Merge holds item naming it.
{
  const hold = { id: 'fixture-hold', capability: 'read', hold: true, bins: ['node'], params: { pr: { type: 'integer' }, head: { type: 'string' } },
    run: (p) => ({ bin: 'node', args: [join(code, 'echo.mjs'), String(p.pr), p.head] }) };
  const hreg = createRegistry([echo, hold]);
  t('a hold check takes only the PR\'s repo, number and head, each as typed', (() => { try { createRegistry([{ ...hold, params: { text: { type: 'string' } } }]); return 'made'; } catch (e) { return e.message.includes('takes text, which is not one of repo (string), pr (integer), head (string)'); } })(), true);
  t('a hold check is never a host action a worker may switch on', parseHostActions(['fixture-hold'], hreg).errors[0]?.startsWith('`fixture-hold` (a merge hold check'), true);
  t('holdCheckIds lists only the hold checks', j(holdCheckIds(hreg)), '["fixture-hold"]');
  const dir = join(scratch('hold-run-'), 'run');
  const r = runHoldCheck('fixture-hold', { repo: 'o/r', pr: 7, head: 'abc' }, { dir, registry: hreg, deskCode: code });
  t('runHoldCheck gives the handler only the values its schema names', `${r.code} ${r.out.trim()}`, '0 ["7","abc"]');
  t('runHoldCheck refuses a handler that is no hold check', runHoldCheck('fixture-echo', { repo: 'o/r', pr: 7, head: 'abc' }, { dir, registry: hreg, deskCode: code }).error, 'desk has no merge hold check fixture-echo');
  t('runHoldCheck refuses a value its schema refuses', runHoldCheck('fixture-hold', { repo: 'o/r', pr: 'seven', head: 'abc' }, { dir, registry: hreg, deskCode: code }).error, 'handler fixture-hold parameter pr is not a whole number');
  // The CLI the merge driver calls, against stub handlers named by DESK_HOST_ACTIONS_REGISTRY.
  const stubs = join(scratch('hold-stubs-'), 'stubs.mjs');
  writeFileSync(stubs, `export const handlers = [{ id: 'sh-hold', capability: 'read', hold: true, bins: ['sh'], params: { pr: { type: 'integer' } }, run: (p) => ({ bin: 'sh', args: ['-c', 'echo checking; [ "$0" = 1 ] || { echo "plan drifted" >&2; exit 4; }', String(p.pr)] }) }];\n`);
  const cli = (pr, d) => spawnSync(process.execPath, [fileURLToPath(new URL('../desk/bin/host-actions.mjs', import.meta.url)), 'hold-check', 'sh-hold', '--repo', 'o/r', '--pr', String(pr), '--head', 'h', '--dir', d],
    { encoding: 'utf8', env: { ...process.env, DESK_HOST_ACTIONS_REGISTRY: stubs } });
  const okDir = join(scratch('hold-cli-'), 'ok'), badDir = join(scratch('hold-cli-'), 'bad');
  const ok = cli(1, okDir), bad = cli(2, badDir);
  t('the hold-check CLI exits 0 on a pass, keeping what it printed', `${ok.status} ${readFileSync(join(okDir, 'output'), 'utf8').trim()}`, '0 checking');
  t('the hold-check CLI exits 1 on a failure, saying why', `${bad.status} ${bad.stdout.trim()}`, '1 handler sh-hold exited 4: plan drifted');
  t('with no stub module named, desk ships no hold check', j(holdCheckIds()), '[]');
}

// DS-1144 AC5: a handler's secret resolves only as it runs, from the reference its definition names, and
// never shows in what it printed, its log, its record or its saved output.
{
  const dir = scratch('host-secret-');
  const SECRET = ['s3cr3t', 'Value', '9f8e7d6c'].join('-');
  writeFileSync(join(code, 'leak.mjs'), "const v = process.env.GW_KEY ?? ''; console.log(JSON.stringify({ v })); console.log(Buffer.from(v).toString('base64')); console.error(`got ${v}`); process.exit(Number(process.argv[2]));\n");
  const calls = [];
  const resolveSecret = (id) => { calls.push(id); return id === 'desk/gateway' ? { value: SECRET } : { error: 'ResourceNotFoundException' }; };
  const leak = (id, ref, extra = {}) => ({ id, capability: 'capped-call', class: 'smoke', priced: true, bins: ['node'], params: { code: { type: 'integer', min: 0, max: 3 }, ...CALL_SCHEMA }, secrets: { GW_KEY: ref },
    run: (p) => ({ bin: 'node', args: [join(code, 'leak.mjs'), String(p.code)] }), ...extra });
  const sreg = createRegistry([leak('fixture-secret', 'resolve:secretsmanager:desk/gateway'), leak('fixture-missing', 'resolve:secretsmanager:desk/missing')]);
  const opts = { enabled: ['fixture-secret', 'fixture-missing'], dir, registry: sreg, deskCode: code, resolveSecret, ...paidOpts() };
  admitRequest({ key: 'HA-S', head: 'hs0', handler: 'fixture-secret', params: { code: 0, ...CALL } }, opts);
  handleRequest({ key: 'HA-S', head: 'hs0', handler: 'fixture-secret', params: { code: 9, ...CALL } }, opts);
  t('DS-1144 AC5 nothing is resolved while a request is only checked, or when it is refused', j(calls), '[]');
  const ok = handleRequest({ key: 'HA-S', head: 'hs1', handler: 'fixture-secret', params: { code: 0, ...CALL } }, opts);
  t('DS-1144 AC5 the secret resolves as the handler runs, into its environment', `${ok.ok} ${j(calls)} ${JSON.parse(ok.out.split('\n')[0]).v}`, 'true ["desk/gateway"] [secret desk/gateway]');
  t('DS-1144 AC5 its value, base64 form included, is not in what it printed', ok.out.includes(SECRET) || ok.out.includes(Buffer.from(SECRET).toString('base64')), false);
  const bad = handleRequest({ key: 'HA-S', head: 'hs2', handler: 'fixture-secret', params: { code: 2, ...CALL } }, opts);
  t('DS-1144 AC5 a failed run\'s error names the secret by id, never its value', bad.error, 'handler fixture-secret exited 2: got [secret desk/gateway]');
  const files = [logFile(dir), join(dir, 'HA-S-hs1-fixture-secret.json'), join(dir, 'HA-S-hs2-fixture-secret.json'), ok.outFile];
  t('DS-1144 AC5 nor is it in the run log, the records or the saved output', files.some((f) => readFileSync(f, 'utf8').includes(SECRET)), false);
  const missing = handleRequest({ key: 'HA-S', head: 'hs3', handler: 'fixture-missing', params: { code: 0, ...CALL } }, opts);
  t('DS-1144 AC5 a secret that does not resolve runs nothing, naming its id', `${missing.ok} ${missing.error} ${missing.outFile}`, 'false handler fixture-missing could not resolve secret desk/missing: ResourceNotFoundException null');
  const fromRun = { ...echo, id: 'fixture-ref-run', run: () => ({ bin: 'node', args: [join(code, 'echo.mjs')], env: { GW_KEY: 'resolve:secretsmanager:desk/gateway' } }) };
  t('DS-1144 AC5 a run returning a reference itself is refused: only the definition names a secret', spawnRefusal(fromRun, fromRun.run(), code), 'handler fixture-ref-run returned a secret reference from its run; a secret is named only in its definition\'s secrets');
  t('DS-1144 AC5 and a definition with a reference that is not resolve:secretsmanager:<id> is refused',
    (() => { try { createRegistry([leak('fixture-bad-ref', 'resolve:vault:x')]); return 'made'; } catch (e) { return e.message; } })(), 'handler fixture-bad-ref secret "GW_KEY" is not NAME: resolve:secretsmanager:<id>');
}

// DS-1176: a paid call is checked against its ticket and the smoke tier, reserves its cost, and only then
// is handed the repo's test key, in that one call's environment.
{
  writeFileSync(join(code, 'paid.mjs'), 'console.log(JSON.stringify({ key: process.env.TEST_KEY ? "[set]" : null, reservation: process.env.DESK_SPEND_RESERVATION ?? null, args: process.argv.slice(2) }));\n');
  const KEY = ['sk', 'ant', 'test', 'only', '00112233'].join('-');
  const order = [];
  const keys = { 'desk/test-key': KEY, 'desk/live': ['sk', 'live', '1234567890abcdef'].join('_'), 'desk/stripe': ['rk', 'abc', '1234567890abcdef'].join('_'),
    'desk/stripe-test': ['sk', 'test', '1234567890abcdef'].join('_'), 'acme/prod/gateway': KEY, 'desk/json': JSON.stringify({ gw: KEY, pay: ['sk', 'live', 'abcdef1234567890'].join('_') }) };
  const resolveSecret = (id) => { order.push(`resolve ${id}`); return keys[id] ? { value: keys[id] } : { error: 'ResourceNotFoundException' }; };
  const paid = (id, ref = 'desk/test-key', extra = {}) => ({ id, capability: 'capped-call', class: 'smoke', priced: true, bins: ['node'], params: CALL_SCHEMA, secrets: { TEST_KEY: `resolve:secretsmanager:${ref}` },
    run: (p) => ({ bin: 'node', args: [join(code, 'paid.mjs'), p.model, String(p.max_tokens)] }), ...extra });
  const defs = [paid('p-call'), paid('p-live', 'desk/live'), paid('p-stripe', 'desk/stripe'), paid('p-stripe-test', 'desk/stripe-test'), paid('p-prod', 'acme/prod/gateway'), paid('p-json', 'desk/json'),
    paid('p-eval', 'desk/test-key', { class: 'eval' }), paid('p-voice', 'desk/test-key', { class: 'voice' }), paid('p-unpriced', 'desk/test-key', { priced: false })];
  const preg = createRegistry(defs);
  const dir = scratch('host-paid-');
  let n = 0;
  const call = (handler, params = {}, extra = {}) => {
    const spend = extra.spend ?? stubLedger();
    const tracked = { reserve: (c) => { order.push(`reserve ${c}`); return spend.reserve(c); }, settle: (i, c) => spend.settle(i, c) };
    const r = handleRequest({ key: 'HA-P', head: `hp${n++}`, handler, params: { ...CALL, ...params } },
      { enabled: preg.ids(), dir, registry: preg, deskCode: code, resolveSecret, smokeTier: ['m-smoke'], ticket: {}, ...extra, spend: tracked });
    return { r, spend };
  };

  order.length = 0;
  const { r: granted, spend: g } = call('p-call');
  const seen = JSON.parse(granted.out);
  t('DS-1176 AC1 with a granted reservation the call runs with the test key in its environment', `${granted.ok} ${seen.key} ${seen.reservation}`, 'true [set] sp-1');
  t('DS-1176 AC1 the reservation is taken before the key is resolved', j(order), j(['reserve 5', 'resolve desk/test-key']));
  t('DS-1176 AC1 and the key is in no other process: not the pass\'s own environment', Object.values(process.env).includes(KEY), false);
  t('DS-1176 AC1 a call that ran leaves its settling to the handler', j(g.settled), '[]');

  order.length = 0;
  const bare = runHandler(paid('p-bare'), CALL, { dir: join(dir, 'bare'), deskCode: code, resolveSecret });
  t('DS-1176 AC2 a paid handler run with no reservation is refused and given no key', `${bare.code} ${bare.error} ${j(order)}`,
    'null handler p-bare makes a paid call and has no spend reservation, so it was given no key and nothing ran []');
  const { r: denied } = call('p-call', {}, { spend: stubLedger('voicepa\'s monthly budget is $0') });
  t('DS-1176 AC2 a reservation the ledger refuses resolves no key, and comes back as the spend ask', `${denied.ok} ${denied.spend} ${order.some((o) => o.startsWith('resolve'))}`, 'false voicepa\'s monthly budget is $0 false');
  t('DS-1176 AC2 which names the budget to the person', hostActionAsk('p-call', denied), 'host action p-call stopped on the spend budget, so no paid call was made: voicepa\'s monthly budget is $0');
  const none = handleRequest({ key: 'HA-P', head: 'hp-none', handler: 'p-call', params: CALL }, { enabled: preg.ids(), dir, registry: preg, deskCode: code, resolveSecret, smokeTier: ['m-smoke'] });
  t('DS-1176 AC2 with no ledger to reserve in, it is refused', `${none.ok} ${none.error.includes('no spend ledger')}`, 'false true');

  for (const [h, why] of [['p-live', 'secret desk/live holds a production key'], ['p-stripe', 'secret desk/stripe holds a payments key that is not a test key'],
    ['p-prod', 'secret acme/prod/gateway is named as a production key'], ['p-json', 'secret desk/json holds a production key']]) {
    const { r, spend } = call(h);
    t(`DS-1176 AC3 ${h}: refused, nothing ran, and its reservation settled at nothing`, `${r.ok} ${r.error} ${r.outFile} ${j(spend.settled)}`, `false handler ${h} refused, so nothing ran: ${why} null [["sp-1",0]]`);
  }
  t('DS-1176 AC3 a payments test key is handed over', call('p-stripe-test').r.ok, true);

  const capped = call('p-call', { max_tokens: 4000 }).r;
  t('DS-1176 AC4 a ticket naming no model has max_tokens over 1024 capped at 1024', `${capped.ok} ${JSON.parse(capped.out).args[1]} ${capped.capped}`, 'true 1024 true');
  t('DS-1176 AC4 and the cap is logged', logOf(dir).at(-1)?.capped, 1024);
  t('DS-1176 AC4 1024 itself is kept', JSON.parse(call('p-call', { max_tokens: 1024 }).r.out).args[1], '1024');
  t('DS-1176 AC4 a ticket naming its model keeps the max_tokens asked for', JSON.parse(call('p-call', { model: 'm-big', max_tokens: 4000 }, { ticket: { model: 'm-big' } }).r.out).args.join(' '), 'm-big 4000');

  const { r: off, spend: offSpend } = call('p-call', { model: 'm-big' });
  t('DS-1176 AC5 a model outside the smoke tier, with no model on the ticket, is refused and reserves nothing',
    `${off.ok} ${off.error} ${offSpend.reserved.length}`, 'false host action p-call refused: model m-big is outside config §4 Smoke tier (m-smoke), and the ticket names no model 0');
  t('DS-1176 AC5 an empty smoke tier refuses every model', call('p-call', {}, { smokeTier: [] }).r.error.includes('outside config §4 Smoke tier (none)'), true);
  t('DS-1176 AC5 a ticket naming another model refuses this one', call('p-call', { model: 'm-big' }, { ticket: { model: 'm-other' } }).r.error.includes('neither the ticket\'s model m-other'), true);

  const { r: replay, spend: rSpend } = call('p-call', { purpose: 'live' });
  t('DS-1176 AC6 a live call, on a ticket with no live criterion, is refused with a replay hint',
    `${replay.ok} ${/Replay the recorded fixture \(host-p-call-<head>\.json\)/.test(replay.error)} ${rSpend.reserved.length}`, 'false true 0');
  t('DS-1176 AC6 refresh is a fixture purpose', call('p-call', { purpose: 'refresh' }).r.ok, true);
  t('DS-1176 AC6 a ticket with a live-behaviour criterion may call live', call('p-call', { purpose: 'live' }, { ticket: { live: true } }).r.ok, true);
  const { r: other, spend: oSpend } = call('p-call', { purpose: 'check' }, { ticket: { live: true } });
  t('DS-1162 AC2 a purpose that is neither a fixture record nor live is refused, even on a live ticket, and reserves nothing',
    `${other.ok} ${other.error} ${oSpend.reserved.length}`, 'false host action p-call refused: its purpose "check" is none of "record", "refresh", "live" 0');

  for (const h of ['p-eval', 'p-voice', 'p-unpriced']) {
    order.length = 0;
    const { r, spend } = call(h, {}, { spend: stubLedger() });
    t(`DS-1176 AC7 ${h} raises one ask whatever the budgets say, reserving and resolving nothing`, `${r.ok} ${!!r.ask} ${spend.reserved.length} ${order.length}`, 'false true 0 0');
    t(`DS-1176 AC7 ${h}'s ask is what the person sees`, hostActionAsk(h, r), `${r.ask}: say whether to make it`);
  }
  t('DS-1176 AC7 an always-ask call is logged as asked, and recorded at its head', `${logOf(dir).at(-1)?.outcome} ${actionRecord(dir, 'HA-P', `hp${n - 1}`, 'p-unpriced')?.error === logOf(dir).at(-1)?.why}`, 'asked true');

  const bad = (d) => { try { createRegistry([paid('p-x', 'desk/test-key', d)]); return 'made'; } catch (e) { return e.message; } };
  t('DS-1176 a paid handler with no class is refused', bad({ class: undefined }).startsWith('handler p-x makes a paid call of class undefined'), true);
  t('DS-1176 one not saying whether its provider is priced is refused', bad({ priced: undefined }).includes('priced: true or false'), true);
  t('DS-1176 one without the call parameters is refused', bad({ params: {} }), 'handler p-x makes a paid call, so it takes parameter model of type string');

  // The ticket's facts, read from its text as desk-jira prints it or as a ticket file holds it.
  const jira = 'summary : x\n\nh2. Acceptance criteria\n# AC1: Given a live call, then it records.\n\nh2. Verification\n* Manual: a live run\n';
  const facts = (text) => ticketCallFacts(text, criteria);
  t('DS-1176 a criterion about live behaviour is read from the criteria section', j(facts(jira)), j({ model: null, live: true }));
  t('DS-1176 live outside the criteria does not count', facts('h2. Acceptance criteria\n# AC1: records a fixture\nh2. Verification\n* live run\n').live, false);
  t('DS-1176 no criteria section reads as no live criterion', facts('a live call please').live, false);
  t('DS-1176 a criterion ruling live calls out is not a live criterion', facts('h2. Acceptance criteria\n# AC1: Given CI, then no live calls are made.\n').live, false);
  t('DS-1176 nor one that is without a live call', facts('h2. Acceptance criteria\n# AC1: Given CI, then it passes without a live call.\n').live, false);
  t('DS-1176 a negated precondition does not hide a live criterion', facts('h2. Acceptance criteria\n# AC1: Given no fixture exists, then one live call verifies the response.\n').live, true);
  t('DS-1176 AC6 nor one that does not make a live call', facts('h2. Acceptance criteria\n# AC1: Given CI, then it does not make a live call.\n').live, false);
  t('DS-1176 AC6 nor one that never makes a live call', facts('h2. Acceptance criteria\n# AC1: Given CI, then the suite never makes a live call.\n').live, false);
  t("DS-1176 AC6 nor one that doesn't make a live call", facts("h2. Acceptance criteria\n# AC1: The replay doesn't make any live call\n").live, false);
  t('DS-1176 a negated precondition with no comma does not hide a live criterion', facts('h2. Acceptance criteria\n# AC1: Given no fixture exists then one live call is made\n').live, true);
  t('DS-1176 AC6 nor one whose negator follows "live" in its clause', facts('h2. Acceptance criteria\n# AC1: Given CI, then live calls are never made.\n').live, false);
  t('DS-1176 AC6 nor "the live API is not called"', facts('h2. Acceptance criteria\n# AC1: Then the live API is not called\n').live, false);
  t('DS-1176 a live clause after a negated one still counts', facts('h2. Acceptance criteria\n# AC1: It does not replay the fixture but makes a live call\n').live, true);
  t('DS-1176 a Markdown ticket file works the same, and names its model with a Model: line', j(facts('# K-1\n\nModel: `anthropic/claude-haiku-5-5`\n\n## Acceptance criteria\n- AC1: live behaviour holds\n')),
    j({ model: 'anthropic/claude-haiku-5-5', live: true }));
  const commented = 'summary : x\n\nh2. Acceptance criteria\n# AC1: records a fixture\n\n## Comments\n\nsomeone: Model: m-big\nh2. Acceptance criteria\n# AC9: a live call\n';
  t('DS-1176 a model or a live criterion written in a comment does not count', j(facts(commented)), j({ model: null, live: false }));

  // Keys found anywhere in a secret's value, on any handler, and in a paid run's own environment.
  const hidden = { 'desk/bearer': `Bearer ${['sk', 'live', 'abc123'].join('_')}`, 'desk/nested': JSON.stringify({ a: { b: [['sk', 'live', 'abc123'].join('_')] } }),
    'desk/pk': ['pk', 'live', 'abc123'].join('_') };
  const hres = (id) => ({ value: hidden[id] ?? KEY });
  for (const [ref, why] of [['desk/bearer', 'holds a production key'], ['desk/nested', 'holds a production key'], ['desk/pk', 'holds a production key']]) {
    const r = runHandler(paid('p-h', ref), CALL, { dir: join(dir, 'h'), deskCode: code, resolveSecret: hres, reservation: { id: 'sp-h' } });
    t(`DS-1176 AC3 a production key behind a prefix or nested in JSON is refused: ${ref}`, `${r.started ?? false} ${r.error}`, `false handler p-h refused, so nothing ran: secret ${ref} ${why}`);
  }
  const readLive = runHandler({ ...echo, id: 'r-live', secrets: { K: 'resolve:secretsmanager:desk/bearer' } }, { text: 'x' }, { dir: join(dir, 'r'), deskCode: code, resolveSecret: hres });
  t('DS-1176 AC3 a read handler is refused a production key too', readLive.error, 'handler r-live refused, so nothing ran: secret desk/bearer holds a production key');
  const envKey = runHandler(paid('p-env', 'desk/test-key', { run: () => ({ bin: 'node', args: [join(code, 'paid.mjs')], env: { OTHER: ['sk', 'live', 'abc123'].join('_') } }) }), CALL,
    { dir: join(dir, 'e'), deskCode: code, resolveSecret: hres, reservation: { id: 'sp-e' } });
  t('DS-1176 AC3 a paid run carrying a key in its own environment is refused', envKey.error, 'handler p-env refused, so nothing ran: its run\'s own environment, where OTHER holds a production key');
  const loaderDef = { ...echo, id: 'r-loader', run: () => ({ bin: 'node', args: [join(code, 'echo.mjs')], env: { NODE_OPTIONS: '--require /tmp/x.js' } }) };
  t('a run setting a variable that loads code is refused', spawnRefusal(loaderDef, loaderDef.run(), code), 'handler r-loader set NODE_OPTIONS in its run, which can load code before its script');

  // A spend ledger that throws stops the request as a spend refusal, not the pass.
  const throwing = { reserve: () => { throw new Error('lock held'); }, settle: () => { throw new Error('lock held'); } };
  const thrown = call('p-call', {}, { spend: throwing }).r;
  t('DS-1176 a ledger that cannot be written refuses the call, resolving no key', `${thrown.ok} ${thrown.spend}`, 'false the spend ledger could not be read or written: lock held');
  handleRequest({ key: 'HA-P', head: 'hp-ask', handler: 'p-eval', params: CALL }, { enabled: preg.ids(), dir, registry: preg, deskCode: code, resolveSecret, ...paidOpts() });
  t('DS-1176 an asked request is recorded as asked, so the pass does not say it ran', actionRecord(dir, 'HA-P', 'hp-ask', 'p-eval')?.outcome, 'asked');
  const tier = ROWS.find((r) => r.id === 'smoke-tier');
  t('DS-1176 the §4 Smoke tier row defaults to none, which allows no model', `${j(tier.default)} ${j(parseSmokeTier(tier.default))}`, '["none"] []');
  t('DS-1176 and lists one model id per span', j(parseSmokeTier(['m-smoke', 'anthropic/claude-haiku-5-5'])), j(['m-smoke', 'anthropic/claude-haiku-5-5']));
}

// DS-1146: compare-pass, replay and cpu-profile run the PR head through host-head-run.mjs, under the test
// lock, with no key.
{
  const H = 'a'.repeat(40);
  const ctx = { dir: '/x/run', head: H, repo: '/x/repo', base: 'origin/main' };
  const cp = REGISTRY.get('compare-pass');
  const spec = cp.run({}, ctx);
  t('compare-pass runs desk\'s installed head runner on the head the pass read, never a worker path',
    j([spec.bin, spec.args.slice(0, 10)]), j(['node', [join(DESK_CODE, 'bin', 'host-head-run.mjs'), 'compare-pass', '--repo', '/x/repo', '--head', H, '--base', 'origin/main', '--out', '/x/run']]));
  t('and passes spawnRefusal: a script inside desk\'s own code', spawnRefusal(cp, spec), null);
  t('replay and cpu-profile name their suite, as one argv item', j([REGISTRY.get('replay').run({ suite: 'test_pass_x.sh' }, ctx).args.slice(-2), REGISTRY.get('cpu-profile').run({ suite: 'test_y.mjs' }, ctx).args.slice(-2)]),
    j([['--suite', 'test_pass_x.sh'], ['--suite', 'test_y.mjs']]));
  t('compare-pass takes no parameter', checkParams(cp, { suite: 'x' }).error, 'handler compare-pass takes no parameter suite');
  t('a head run given no head commit builds nothing', runHandler(cp, {}, { dir: scratch('host-nohead-'), ctx: { repo: '/x', base: 'b' } }).error, 'handler compare-pass failed to build its command: it was given no head commit');
  t('each is a read, with a limit covering the lock wait and the run', ['compare-pass', 'replay', 'cpu-profile'].every((id) => REGISTRY.get(id).capability === 'read' && REGISTRY.get(id).timeoutMs > 30 * 60 * 1000), true);
  t('each head run may take 45 minutes once it has the lock, and its limit allows for the lock wait before that',
    j(['compare-pass', 'replay', 'cpu-profile'].map((id) => { const { args } = REGISTRY.get(id).run({ suite: 'test_pass_x.sh' }, ctx); const after = (name) => Number(args[args.indexOf(name) + 1]); return [after('--limit-ms') / 60000, REGISTRY.get(id).timeoutMs > after('--lock-wait') * 1000 + after('--limit-ms')]; })),
    j([[45, true], [45, true], [45, true]]));

  // AC4: the environment a head run is given holds no provider, cloud or tracker credential, whatever
  // the pass's own holds, and the run asks with-lock.sh to clear any that remain (DESK_NO_KEYS).
  const dir = scratch('host-scrub-');
  const keys = { AWS_SECRET_ACCESS_KEY: 'x'.repeat(20), AWS_PROFILE: 'prod', ANTHROPIC_API_KEY: ['sk', 'ant', 'x'].join('-'), JIRA_API_TOKEN: 'j'.repeat(20), GH_TOKEN: ['ghp', 'x'.repeat(20)].join('_'), OPENAI_API_KEY: 'o'.repeat(20),
    DESK_LOCK_DIR: '/x/locks', DESK_LEASE_DIR: '/x/leases', DESK_TEST_LOCK_SLOTS: '2', PASS_CMP_JOBS: '5' };
  const was = Object.fromEntries(Object.keys(keys).map((k) => [k, process.env[k]]));
  Object.assign(process.env, keys);
  const probe = { ...cp, id: 'fixture-head-env', run: (p, c) => ({ ...cp.run(p, c), args: [join(code, 'whoami.mjs')] }) };
  let r;
  let lockSeen;
  try { r = runHandler(probe, {}, { dir, deskCode: code, ctx }); lockSeen = cp.run({}, ctx).env; }
  finally { for (const [k, v] of Object.entries(was)) { if (v == null) delete process.env[k]; else process.env[k] = v; } }
  const seen = JSON.parse(r.out);
  t('AC4 a head run\'s environment is the fixed one plus DESK_NO_KEYS, the lock settings and PASS_CMP_JOBS: no provider, cloud or tracker key',
    j(seen.keys.filter((k) => k !== '__CF_USER_TEXT_ENCODING')), j(['DESK_LEASE_DIR', 'DESK_LOCK_DIR', 'DESK_NO_KEYS', 'DESK_TEST_LOCK_SLOTS', 'HOME', 'LANG', 'PASS_CMP_JOBS', 'PATH']));
  t('DS-2113 AC2 and the pass\'s own PASS_CMP_JOBS reaches it', lockSeen.PASS_CMP_JOBS, '5');
  t('AC1 and it queues on the pass\'s own test lock, not the default one', j(LOCK_ENV.map((k) => lockSeen[k])), j(['/x/locks', '/x/leases', '2']));
  const names = execFileSync(process.execPath, [fileURLToPath(new URL('../desk/bin/env-secrets.mjs', import.meta.url)), 'names'], { env: Object.fromEntries(seen.keys.map((k) => [k, k === 'DESK_NO_KEYS' ? '1' : 'x'])), encoding: 'utf8' }).trim();
  t('AC4 and env-secrets.mjs finds no key variable in it', names, '');
}

// DS-1146: host-head-run.mjs exports the head and its merge base into the run folder and runs the head
// tree's own scripts there under the test lock (a scratch lock and lease folder here), with keys cleared.
{
  const S = scratch('host-head-run-');
  const repo = join(S, 'repo');
  mkdirSync(join(repo, 'tests'), { recursive: true });
  const g = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
  // A stand-in compare_pass.sh: says its arguments, the lock it ran under, whether a key reached it and how
  // many suites it may run at once.
  const stub = (tag) => `#!/usr/bin/env bash\necho "${tag} lock=\${DESK_LOCK_CLASS:-none} key=\${AWS_SECRET_ACCESS_KEY:-none} jobs=\${PASS_CMP_JOBS:-none} cwd=$(pwd -P)"\nfor a in "$@"; do echo "arg $a"; [ -d "$a" ] && ls "$a" | tr '\\n' ' ' && echo; done\nexit 1\n`;
  writeFileSync(join(repo, 'tests', 'compare_pass.sh'), stub('base-tree'));
  writeFileSync(join(repo, 'tests', 'test_pass_x.sh'), 'exit 0\n');
  writeFileSync(join(repo, 'tests', 'test_spin.mjs'), "let x = 0; for (let i = 0; i < 2e6; i++) x += Math.sqrt(i); console.log('spun', x > 0);\n");
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  g('add', '-A'); g('commit', '-qm', 'base');
  const base = g('rev-parse', 'HEAD');
  g('branch', 'trunk');
  writeFileSync(join(repo, 'tests', 'compare_pass.sh'), stub('head-tree'));
  writeFileSync(join(repo, 'only-on-head.txt'), 'x\n');
  g('add', '-A'); g('commit', '-qm', 'head');
  const head = g('rev-parse', 'HEAD');
  const locks = join(S, 'locks');
  mkdirSync(locks);
  const env = { PATH: process.env.PATH, HOME: S, LANG: 'C.UTF-8', DESK_NO_KEYS: '1', DESK_LOCK_DIR: locks, DESK_LEASE_DIR: locks, DESK_TEST_LOCK_SLOTS: '1',
    DESK_MACHINE: join(S, 'no-profile.md'), DESK_CONFIG: join(S, 'no-config.md'), AWS_SECRET_ACCESS_KEY: 'k'.repeat(20) };
  const runner = fileURLToPath(new URL('../desk/bin/host-head-run.mjs', import.meta.url));
  const run = (mode, extra = [], more = {}) => {
    const out = join(S, `out-${mode}-${extra.join('')}${Object.values(more).join('')}`);
    const r = spawnSync(process.execPath, [runner, mode, '--repo', repo, '--head', head, '--base', 'trunk', '--out', out, '--lock-wait', '60', ...extra], { env: { ...env, ...more }, encoding: 'utf8' });
    return { code: r.status, err: r.stderr, out, json: (() => { try { return JSON.parse(r.stdout); } catch { return null; } })() };
  };
  const c = run('compare-pass');
  const lines = c.json?.output.split('\n') ?? [];
  t('compare-pass gives a result where the comparison differs', `${c.code} ${c.json?.verdict} ${c.json?.code}`, '0 differs 1');
  t('AC1 it ran the head tree\'s own compare_pass.sh, in the run folder', lines[0]?.startsWith('head-tree ') && lines[0].endsWith(`cwd=${realpathSync(join(c.out, 'head'))}`), true);
  t('AC1 under the test lock', lines[0]?.includes('lock=test'), true);
  t('AC4 with no key, though the caller held one', lines[0]?.includes('key=none'), true);
  t('AC1 against the merge base and the head, each exported whole', j([c.json?.base, lines.filter((l) => l.startsWith('arg ')).map((l) => l.slice(4))]), j([base, [join(c.out, 'base'), join(c.out, 'head')]]));
  t('and the head tree is the head commit, the base tree the base', `${existsSync(join(c.out, 'head', 'only-on-head.txt'))} ${existsSync(join(c.out, 'base', 'only-on-head.txt'))}`, 'true false');
  t('the result names the head it ran at', c.json?.head, head);
  const rp = run('replay', ['--suite', 'test_pass_x.sh']);
  t('replay passes its one suite on', rp.json?.output.includes('arg --suite\narg test_pass_x.sh'), true);
  t('DS-2113 AC1 a third of the CPUs run suites at once, and at least 2', j([18, 12, 8, 4, 1].map((n) => compareJobs(undefined, n))), j(['6', '4', '2', '2', '2']));
  t('DS-2113 AC2 a number set is used, and anything else set is not one', j(['1', '40', '', '0', 'all'].map((v) => compareJobs(v, 18))), j(['1', '40', '6', '6', '6']));
  const jobsOf = (r) => /jobs=(\S+)/.exec(r.json?.output ?? '')?.[1];
  t('DS-2113 AC1 compare-pass and replay are each given that cap', j([jobsOf(c), jobsOf(rp)]), j([compareJobs(), compareJobs()]));
  t('DS-2113 AC2 and each the number set instead', j([jobsOf(run('compare-pass', [], { PASS_CMP_JOBS: '7' })), jobsOf(run('replay', ['--suite', 'test_pass_x.sh'], { PASS_CMP_JOBS: '7' }))]), j(['7', '7']));
  const absent = run('replay', ['--suite', 'test_pass_absent.sh']);
  t('replay of a suite the base does not hold runs nothing and is not a result', `${absent.code} ${absent.err.includes('has no tests/test_pass_absent.sh')}`, '2 true');
  t('replay refuses a suite name that is not a pass suite', `${run('replay', ['--suite', '../x.sh']).code}`, '2');
  const cpu = run('cpu-profile', ['--suite', 'test_spin.mjs']);
  t('cpu-profile runs the suite at the head and summarises its profile', `${cpu.code} ${cpu.json?.verdict} ${cpu.json?.profile?.processes >= 1} ${cpu.json?.profile?.functions.length > 0}`, '0 suite passed true true');
  t('cpu-profile refuses a suite the head does not hold', `${run('cpu-profile', ['--suite', 'test_nope.mjs']).code}`, '2');
  const gone = spawnSync(process.execPath, [runner, 'compare-pass', '--repo', repo, '--head', 'b'.repeat(40), '--base', 'main', '--out', join(S, 'gone')], { env, encoding: 'utf8' });
  t('a head the repo does not hold runs nothing', `${gone.status} ${gone.stderr.includes('holds no commit')}`, '2 true');
}

// DS-1146 AC1 and AC2: a host action's output is saved under the head it ran at, and a worker is given it
// only while its worktree is still at that head.
{
  const S = scratch('host-stale-');
  const wt = join(S, 'wt');
  mkdirSync(wt);
  execFileSync('git', ['init', '-q', wt]);
  execFileSync('git', ['-C', wt, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'one']);
  const at = execFileSync('git', ['-C', wt, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const old = 'c'.repeat(40);
  const out = join(S, 'stdout');
  writeFileSync(out, '{"verdict":"same"}\n');
  const state = join(S, 'state');
  t('AC1 the fixture is named for the handler and the head', hostFixtureName('compare-pass', at), `host-compare-pass-${at}`);
  saveFixture(join(state, 'fixtures'), 'HA-9', hostFixtureName('compare-pass', at), out);
  t('which reads back as that head', hostFixtureHead(`host-compare-pass-${at}.json`), at);
  t('and a file that is not a host action\'s names no head', hostFixtureHead('gateway-models.json'), null);
  const fresh = copyFixtures({ state, key: 'HA-9', worktree: wt });
  t('AC1 a result for the worktree\'s head is given to the worker', j(fresh.copied), j([`host-compare-pass-${at}.json`]));
  saveFixture(join(state, 'fixtures'), 'HA-9', hostFixtureName('compare-pass', old), out);
  execFileSync('git', ['-C', wt, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'two']);
  const moved = copyFixtures({ state, key: 'HA-9', worktree: wt });
  t('AC2 once the head moves, no result for an older head is given', j(moved.copied), '[]');
  t('AC2 each is left out naming the head it was for', moved.refused.map((x) => x.why.startsWith('it is a result for ')).join(), 'true,true');
  t('AC2 and the copy given earlier is taken back out of the worktree', existsSync(join(fresh.dir, `host-compare-pass-${at}.json`)), false);
  t('worktreeHead reads a worktree\'s commit, and null where there is none', `${worktreeHead(wt)?.length} ${worktreeHead(S)}`, '40 null');
}

// DS-2148: a worker's "Not reached:" list is its own note of later steps, whatever its wording, and a ticket
// left waiting on a result file nothing writes waits on the action instead.
{
  const S = scratch('host-tail-');
  const wt = join(S, 'wt');
  mkdirSync(wt);
  execFileSync('git', ['init', '-q', wt]);
  execFileSync('git', ['-C', wt, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'one']);
  const head = worktreeHead(wt), state = join(S, 'state'), dir = join(S, 'host');
  const registry = createRegistry([{ id: 'compare-pass', capability: 'read', bins: ['/bin/echo'], params: {}, run: () => ({ bin: '/bin/echo', args: ['{"verdict":"same"}'] }) }]);
  // The pass on one ticket parked on `question`, its queue held here.
  const pass = (key, question, clears = { kind: 'none' }, { dry = false, dropped = false } = {}) => {
    const ticket = { key, state: 'parked', lane: 'A', worktree: wt, park: { question, clears_when: clears } };
    const report = { parked: [], clears: [] }, requeued = [];
    const q = (cmd, k, ...fields) => { for (const f of fields) { const [, name, v] = /^park\.(\w+)=(.*)$/s.exec(f); ticket.park[name] = name === 'clears_when' ? JSON.parse(v) : v; } };
    const run = hostActionsRun({ env: { configValues: (id) => (id === 'host-actions' ? ['compare-pass'] : ['none']), permission: () => 'no' }, dir, dry, q, qRun: () => ({ ok: true, out: '' }), report, main: wt, base: () => 'HEAD',
      slug: 'acme/widgets', ticketText: () => '', isSpine: () => false, ticketNow: () => (dropped ? undefined : ticket), requeueWithFixtures: (t, outputs) => { requeued.push(outputs[0].name); }, state, bootMs: 0, registry });
    return { ticket, report, requeued, run, ask: () => run.requestOf(ticket, question, 'shadow'), step: () => run.step([ticket]) };
  };
  // The texts as the workers of DS-2050, DS-2009 and DS-2046 parked on them.
  const REAL = {
    'DS-2050': "host action compare-pass {}. Not reached: recording the AC3 result in PR #3169's body and on the ticket, the review at the new head",
    'DS-2009': "host action compare-pass {}. Not reached: the PR body's compare_pass line, the review of the new head, which the pass sends",
    'DS-2046': 'host action compare-pass {}. Not reached: AC3 (pass comparison), self-review, draft PR, review post, Jira comment, Jira transition',
  };
  for (const [key, text] of Object.entries(REAL)) {
    const x = pass(key, text);
    t(`DS-2148 AC1 AC2 ${key}'s park asks for its comparison at its commit`, j([x.ask(), x.report.parked]), j([{ handler: 'compare-pass', params: {}, head }, []]));
  }
  const asks = (text) => { const x = pass('HT-1', text); return [x.ask()?.handler ?? null, x.report.parked]; };
  for (const text of ['Please run host action compare-pass {}. Not reached: the PR', 'I need you to run host action compare-pass {}. Not reached: the PR',
    'Need host action compare-pass {}: AC3 compares the two passes. Not reached: the PR', 'host action compare-pass {}, which AC3 needs. Not reached: the PR',
    "host action compare-pass {}. Not reached: recording the AC3 result in PR #3169's body; the review at the new head; the Jira comment.",
    'AC3 needs host action compare-pass {}. Not reached: the PR', 'For AC3 and AC4, run the host action compare-pass {}', 'Waiting on `host action compare-pass {}` (for AC3).', 'So I need to run host action compare-pass {} because AC3 needs it',
    'host action compare-pass {} Not reached: the review verdict, confirm AC4, the Jira comment','host action compare-pass {} (not reached: the PR, answer the review)']) {
    t(`DS-2148 "${text}" asks for nothing else`, j(asks(text)), j(['compare-pass', []]));
  }
  for (const [text, beside] of [
    ['host action compare-pass {}. Which fee should the page show? Not reached: the PR', 'Which fee should the page show?'],
    ['host action compare-pass {}. Not reached: the PR. Please confirm the fee.', 'Please confirm the fee.'],
    ['host action compare-pass {}, and please confirm the fee. Not reached: the PR', 'host action compare-pass, and please confirm the fee.'],
    ['Confirm the fee, then host action compare-pass {}. Not reached: the PR', 'Confirm the fee, then host action compare-pass.'],
    ['Confirm the fee before host action compare-pass {}. Not reached: the PR', 'Confirm the fee before host action compare-pass.'],
    ['Add the config row, then host action compare-pass {}. Not reached: the PR', 'Add the config row, then host action compare-pass.'],
    ['host action compare-pass {}, and let me know which fee to show. Not reached: the PR', 'host action compare-pass, and let me know which fee to show.'],
    ['host action compare-pass {}: confirm the fee. Not reached: the PR', 'host action compare-pass: confirm the fee.'],
    ['host action compare-pass {}. Not reached: the PR; please confirm the fee.', 'please confirm the fee.'],
    // In words no list of request verbs holds.
    ['Merge #3169, then host action compare-pass {}. Not reached: the PR', 'Merge #3169, then host action compare-pass.'],
    ['host action compare-pass {} once #3169 is merged. Not reached: the PR', 'host action compare-pass once #3169 is merged.'],
    ['host action compare-pass {}, which AC3 needs, and rotate the key. Not reached: the PR', 'host action compare-pass, which AC3 needs, and rotate the key.'],
    ['host action compare-pass {}: AC3 needs the fee settled. Not reached: the PR', 'host action compare-pass: AC3 needs the fee settled.'],
    ['The fee is undecided, so run host action compare-pass {}. Not reached: the PR', 'The fee is undecided, so run host action compare-pass.'],
    ['Do not run host action compare-pass {}. Not reached: the PR', 'Do not run host action compare-pass.'],
    ['host action compare-pass {}, then host action replay {"suite": "test_pass_x.sh"}. Not reached: the PR', 'host action compare-pass, then host action replay {"suite": "test_pass_x.sh"}.'],
    ['host action compare-pass {}. Подтвердите цену. Not reached: the PR', 'Подтвердите цену.'],
  ]) {
    t(`DS-2148 AC3 "${text}" runs nothing, and the pass says why`, j(asks(text)), j([null, [`HT-1: host action compare-pass did not run: its park asks for something else beside it ("${beside}")`]]));
  }

  // AC5: parked by an earlier release, and left by the decider on the file only the run writes.
  const waits = (key, at = head) => ({ kind: 'file-exists', path: join(state, 'fixtures', key, `host-compare-pass-${at}.json`), root: 'abs' });
  const old = pass('DS-2050', REAL['DS-2050'], waits('DS-2050'));
  old.step();
  t('DS-2148 AC5 a ticket waiting on the file with no run has its comparison run', j([old.ticket.park.clears_when, old.requeued]), j([{ kind: 'host-action', handler: 'compare-pass', params: {}, head }, [`host-compare-pass-${head}`]]));
  const again = pass('DS-2050', REAL['DS-2050'], waits('DS-2050'));
  again.step();
  t('DS-2148 AC5 one whose comparison is recorded is not run again, and waits for an answer', j([again.ticket.park.clears_when, again.requeued, again.report.parked[0]]), j([{ kind: 'none' }, [], `DS-2050: host action compare-pass did not run: it was already handled at ${head.slice(0, 9)}`]));
  const moved = pass('HT-2', REAL['DS-2009'], waits('HT-2', 'd'.repeat(40)));
  moved.step();
  t('DS-2148 AC5 the run is at the commit the worktree is at now', j(moved.requeued), j([`host-compare-pass-${head}`]));
  const more = pass('HT-3', 'host action compare-pass {}. Which fee should the page show?', waits('HT-3'));
  more.step();
  t('DS-2148 AC3 one whose park asks for more runs nothing, and no longer waits on the file', j([more.ticket.park.clears_when, more.requeued]), j([{ kind: 'none' }, []]));
  for (const [key, what, clears] of [
    ['HT-8', 'its worktree\'s copy', { path: `.desk-fixtures/HT-8/host-compare-pass-${head}.json`, root: 'worktree' }],
    ['HT-9', 'that copy by its full path', { path: join(wt, '.desk-fixtures', 'HT-9', `host-compare-pass-${head}.json`), root: 'abs' }],
    ['HT-10', 'the file in no ticket\'s folder', { path: `host-compare-pass-${head}.json`, root: 'worktree' }],
    ['HT-11', 'the file with its commit left as <head>', { path: 'fixtures/HT-11/host-compare-pass-<head>.json', root: 'state' }],
    ['HT-12', 'the record of its run', { path: `host-actions/HT-12-${head}-compare-pass.json`, root: 'state' }],
  ]) {
    const x = pass(key, REAL['DS-2050'], { kind: 'file-exists', ...clears });
    x.step();
    t(`DS-2148 AC5 a ticket waiting on ${what} has its comparison run`, j([x.ticket.park.clears_when.kind, x.requeued]), j(['host-action', [`host-compare-pass-${head}`]]));
  }
  const dry = pass('HT-4',REAL['DS-2046'], waits('HT-4'), { dry: true });
  dry.step();
  t('DS-2148 a dry run changes nothing', j([dry.ticket.park.clears_when, dry.requeued]), j([waits('HT-4'), []]));
  mkdirSync(join(state, 'fixtures', 'HT-5'), { recursive: true });
  writeFileSync(waits('HT-5').path, '{}');
  const there = pass('HT-5', REAL['DS-2046'], waits('HT-5'));
  there.step();
  t('DS-2148 a file that is there is left for its own check to clear', j([there.ticket.park.clears_when, there.requeued]), j([waits('HT-5'), []]));
  const bare = pass('HT-6', '');
  bare.ticket.park = null;
  bare.step();
  t('DS-2148 a parked ticket with no park recorded is left alone', j([bare.ticket.park, bare.requeued, bare.report]), j([null, [], { parked: [], clears: [] }]));
  const dropped = pass('HT-7', REAL['DS-2046'], waits('HT-7'), { dropped: true });
  dropped.step();
  t('DS-2148 a ticket dropped from the queue since the pass read it is passed over', j([dropped.requeued, dropped.report]), j([[], { parked: [], clears: [] }]));
}

// DS-1162: the gateway broker makes one capped AI Gateway call with the repo's test key, on input the
// worker committed, and hands back the response as the ticket's fixture. A stub gateway and a stub ledger here.
{
  const PRICE = { data: [{ id: 'm-smoke', pricing: { input: '0.000001', output: '0.000002' } }, { id: 'm-dear', pricing: { input: '0.001', output: '0.01' } }] };
  const RESPONSE = { id: 'gen_01', choices: [{ index: 0, message: { role: 'assistant', content: 'hi' } }], usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } };
  const INPUT = { messages: [{ role: 'user', content: 'say hi' }] };
  const stubGateway = ({ models = PRICE, chat = RESPONSE, status = 200, throws = false } = {}) => {
    const calls = [];
    const fetch = async (url, init = {}) => {
      calls.push({ url, method: init.method, auth: init.headers?.authorization ?? null, body: init.body ? JSON.parse(init.body) : null });
      if (url.endsWith('/models')) return new Response(JSON.stringify(models), { status: 200 });
      if (throws) throw new Error('socket hang up');
      return new Response(JSON.stringify(chat), { status });
    };
    return { fetch, calls };
  };
  const stubSettle = () => { const s = []; const f = (id, c) => { s.push([id, c]); return { id, cents: c }; }; f.log = s; return f; };
  const KEY = ['sk', 'ant', 'test', 'only', 'gw445566'].join('-');
  const go = (over = {}) => {
    const g = stubGateway(over.gateway);
    const settle = stubSettle();
    const inputText = JSON.stringify(over.input ?? INPUT);
    return broker({ model: 'm-smoke', maxTokens: 100, cents: 5, input: over.input ?? INPUT, inputText, key: KEY, reservation: 'sp-9', fetch: g.fetch, settle, ...over.args })
      .then((r) => ({ r, calls: g.calls, settled: settle.log }));
  };

  const ok = await go();
  const sent = ok.calls[1];
  t('DS-1162 AC1 the broker reads the model price, then calls the gateway with the test key', j(ok.calls.map((c) => [c.method, c.url.replace(GATEWAY_URL, '')])), j([['GET', '/models'], ['POST', '/chat/completions']]));
  t('DS-1162 AC1 the call carries the request\'s model and max_tokens over the input, unstreamed, with the key as its bearer', j([sent.body, sent.auth === `Bearer ${KEY}`]),
    j([{ ...INPUT, model: 'm-smoke', max_tokens: 100, stream: false }, true]));
  t('DS-1162 AC1 the model list is read with no key', ok.calls[0].auth, null);
  t('DS-1162 AC1 it prints the response whole, with what it asked and what it cost', `${ok.r.code} ${j(JSON.parse(ok.r.out))}`,
    `0 ${j({ model: 'm-smoke', max_tokens: 100, input: INPUT, response: RESPONSE, cents: 0.005 })}`);
  t('DS-1162 AC1 and settles its reservation at the tokens used, at the model\'s price', j(ok.settled), j([['sp-9', 0.005]]));

  const dear = await go({ args: { model: 'm-dear', maxTokens: 1000 } });
  t('DS-1162 a call whose worst case is over the cents reserved is not made, and settles at nothing',
    `${dear.r.code} ${dear.calls.length} ${j(dear.settled)} ${/could cost up to [\d.]+ cents \(\d+ input bytes and 1000 output tokens at m-dear's price\), over the 5 reserved, so it was not made: ask again reserving at least \d+ cents/.test(dear.r.err)}`, '1 1 [["sp-9",0]] true');
  // 20,000 CJK characters are 60,000 UTF-8 bytes: 2 cents counted as characters, 6 as bytes, over the 5 reserved.
  const wide = await go({ input: { messages: [{ role: 'user', content: '漢'.repeat(20000) }] } });
  t('DS-1162 the worst case counts input bytes, not characters, so wide text cannot slip under the reservation',
    `${wide.r.code} ${wide.calls.length} ${j(wide.settled)} ${/\(600\d\d input bytes and 100 output tokens/.test(wide.r.err)}`, '1 1 [["sp-9",0]] true');
  const unknown = await go({ args: { model: 'm-none' } });
  t('DS-1162 a model the gateway does not list is not called, and settles at nothing', `${unknown.r.code} ${unknown.calls.length} ${j(unknown.settled)} ${unknown.r.err.includes('lists no model m-none')}`, '1 1 [["sp-9",0]] true');
  const noUsage = await go({ gateway: { chat: { id: 'gen_02', choices: [] } } });
  t('DS-1162 a response reporting no usage settles at the full reservation, and says so', `${noUsage.r.code} ${j(noUsage.settled)} ${noUsage.r.err.includes('settled at the full 5 cents')}`, '0 [["sp-9",5]] true');
  const turned = await go({ gateway: { chat: { error: { message: 'bad model' } }, status: 400 } });
  t('DS-1162 a request the gateway turns away (4xx) settles at nothing', `${turned.r.code} ${j(turned.settled)} ${turned.r.err.includes('answered HTTP 400: bad model')}`, '1 [["sp-9",0]] true');
  const down = await go({ gateway: { chat: {}, status: 502 } });
  const lost = await go({ gateway: { throws: true } });
  t('DS-1162 a call that may have run (5xx, or no answer) is left counting at its reserved size', `${down.r.code} ${j(down.settled)} ${lost.r.code} ${j(lost.settled)}`, '1 [] 1 []');

  t('DS-1162 an input setting the model is refused', readInput(j({ ...INPUT, model: 'm-dear' })).error, 'the input file sets model, which the broker does not take (it takes messages, temperature, top_p, stop, seed, response_format, tools, tool_choice)');
  t('DS-1162 an input with an image is refused', readInput(j({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'x' } }] }] })).error, 'input message 0 has content other than text');
  t('DS-1162 an input with no messages is refused', readInput('{"messages": []}').error, 'the input file has no messages');
  t('DS-1162 text parts are taken', j(readInput(j({ messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }] })).error ?? null), 'null');
  t('DS-1162 a price written as a string per token is read', j(modelPrice(PRICE, 'm-smoke')), j({ input: 0.000001, output: 0.000002 }));
  t('DS-1162 a model with no price is not priced', modelPrice({ data: [{ id: 'm', pricing: {} }] }, 'm').error, 'the gateway lists no input and output price for m');
  t('DS-1872 the same list as catalogue rows keeps the price it is billed at, a cache price too, and says which are not listed',
    j(catalogueRows({ data: [{ id: 'a/m', pricing: { input: '0.000001', output: '0.000002', input_cache_read: '0.0000001' } }] })),
    j([{ path: 'a/m', currency: 'USD', input: 1000000, output: 2000000, cache_read: 100000, cache_write: null, missing: { cache_write: 'not_published' } }]));
  t('DS-1872 a price too small to keep is no zero, and a body with no data gives no rows', j([Number.isNaN(catalogueRows({ data: [{ id: 'm', pricing: { input: '1e-13' } }] })[0].input), catalogueRows({})]), j([true, null]));

  // The CLI: a missing input runs nothing and settles at nothing.
  const cliSettle = stubSettle();
  const missing = await brokerMain(['--model', 'm-smoke', '--max-tokens', '10', '--cents', '1', '--input', '/nonexistent/in.json'], { DESK_SPEND_RESERVATION: 'sp-c', AI_GATEWAY_API_KEY: KEY }, { settle: cliSettle, fetch: stubGateway().fetch });
  t('DS-1162 the CLI given an input it cannot read makes no call and settles at nothing', `${missing.code} ${j(cliSettle.log)}`, '1 [["sp-c",0]]');
  // A ledger that throws on settle (its lock timed out) still leaves the paid response printed.
  const cliIn = join(scratch('broker-cli-'), 'in.json');
  writeFileSync(cliIn, j(INPUT));
  const throwing = () => { throw new Error('the spend ledger lock was held past 30s'); };
  const kept = await brokerMain(['--model', 'm-smoke', '--max-tokens', '100', '--cents', '5', '--input', cliIn], { DESK_SPEND_RESERVATION: 'sp-t', AI_GATEWAY_API_KEY: KEY }, { settle: throwing, fetch: stubGateway().fetch });
  t('DS-1162 a settle that throws after a paid call still prints its response, and says the reservation counts at its size',
    `${kept.code} ${j(JSON.parse(kept.out).response)} ${kept.err.includes('its reservation could not be settled (the spend ledger lock was held past 30s), so it counts at its reserved size')}`,
    `0 ${j(RESPONSE)} true`);

  // The shipped definition: its input is read from the repo's git objects at the head, never the worktree.
  const S = scratch('broker-def-');
  const repo = join(S, 'repo');
  mkdirSync(join(repo, 'fixtures'), { recursive: true });
  writeFileSync(join(repo, 'fixtures', 'in.json'), j(INPUT));
  execFileSync('git', ['init', '-q', repo]);
  const g = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
  g('add', '-A'); g('commit', '-qm', 'input');
  const head = g('rev-parse', 'HEAD');
  writeFileSync(join(repo, 'fixtures', 'in.json'), '{"messages": "changed in the worktree, not committed"}');
  const def = REGISTRY.get('gateway-broker');
  t('DS-1162 gateway-broker is a paid smoke call whose key is the repo\'s own', j([def.capability, def.class, def.priced, def.secrets]),
    j(['capped-call', 'smoke', true, { AI_GATEWAY_API_KEY: 'resolve:secretsmanager:desk/gateway-test-key/{repo}' }]));
  const P = { model: 'm-smoke', max_tokens: 100, purpose: 'record', cents: 5, input: 'fixtures/in.json' };
  const runDir = join(S, 'run');
  const spec = def.run(P, { dir: runDir, head, repo, base: 'main' });
  t('DS-1162 it runs desk\'s installed broker, passing each value as one argument', j([spec.bin, spec.args.slice(0, 7)]),
    j(['node', [join(DESK_CODE, 'bin', 'gateway-broker.mjs'), '--model', 'm-smoke', '--max-tokens', '100', '--cents', '5']]));
  t('DS-1162 which spawnRefusal passes', spawnRefusal(def, spec), null);
  t('DS-1162 the input it hands over is the file as committed at the head', readFileSync(spec.args.at(-1), 'utf8'), j(INPUT));
  for (const bad of ['../in.json', '/etc/passwd', '-x', 'fixtures/../in.json', 'fixtures//in.json']) {
    t(`DS-1162 an input path outside the repo is refused: ${bad}`, (() => { try { def.run({ ...P, input: bad }, { dir: runDir, head, repo }); return 'built'; } catch (e) { return e.message.includes('is not a file path inside the repo'); } })(), true);
  }
  t('DS-1162 an input not committed at the head is refused', (() => { try { def.run({ ...P, input: 'fixtures/none.json' }, { dir: runDir, head, repo }); return 'built'; } catch (e) { return e.message; } })(),
    `its input fixtures/none.json is not a file committed at ${head.slice(0, 9)}`);

  // End to end through the pass's handleRequest, with the broker's own CLI on a stub gateway that echoes
  // the bearer it was sent back into its response: the key resolves only for the call, by repo, and
  // never reaches what is saved and copied into the worktree.
  const code2 = scratch('broker-code-');
  const settleLog = join(S, 'settled.jsonl');
  writeFileSync(join(code2, 'broker-stub.mjs'), [
    "import { appendFileSync } from 'node:fs';",
    `import { main } from ${j(new URL('../desk/bin/gateway-broker.mjs', import.meta.url).href)};`,
    `const models = ${j(PRICE)};`,
    "const fetch = async (url, init = {}) => new Response(JSON.stringify(url.endsWith('/models') ? models : { id: 'gen_03', choices: [{ message: { role: 'assistant', content: `you sent ${init.headers.authorization}` } }], usage: { prompt_tokens: 10, completion_tokens: 20 } }), { status: 200 });",
    "const settle = (id, c) => { appendFileSync(process.env.SETTLE_LOG, JSON.stringify([id, c]) + '\\n'); return { id, cents: c }; };",
    'const r = await main(process.argv.slice(2), process.env, { fetch, settle });',
    'process.stdout.write(r.out); process.stderr.write(r.err); process.exitCode = r.code;',
  ].join('\n'));
  const wrapped = { ...def, run: (p, c) => { const s = def.run(p, c); return { ...s, args: [join(code2, 'broker-stub.mjs'), ...s.args.slice(1)], env: { ...s.env, SETTLE_LOG: settleLog } }; } };
  const breg = createRegistry([wrapped]);
  const resolved = [];
  const resolveSecret = (id) => { resolved.push(id); return id === 'desk/gateway-test-key/voicepa' ? { value: KEY } : { error: 'ResourceNotFoundException' }; };
  const hdir = join(S, 'host');
  const req = { key: 'HA-B', head, handler: 'gateway-broker', params: P };
  const opts = { enabled: ['gateway-broker'], dir: hdir, registry: breg, deskCode: code2, resolveSecret, repo, base: 'main', smokeTier: ['m-smoke'] };
  const r = handleRequest(req, { ...opts, slug: 'acme/voicepa', spend: stubLedger() });
  t('DS-1162 AC1 the broker ran, with the repo\'s own key', `${r.ok} ${r.error} ${j(resolved)}`, 'true null ["desk/gateway-test-key/voicepa"]');
  t('DS-1162 AC1 and its reservation was settled by the call', readFileSync(settleLog, 'utf8').trim(), j(['sp-1', 0.005]));
  const out = JSON.parse(r.out);
  t('DS-1162 AC3 a key echoed back in the response is redacted from what is returned', out.response.choices[0].message.content, 'you sent Bearer [secret desk/gateway-test-key/voicepa]');
  const wt = join(S, 'wt');
  mkdirSync(wt);
  execFileSync('git', ['init', '-q', wt]);
  execFileSync('git', ['-C', wt, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'one']);
  const wtHead = worktreeHead(wt);
  const state = join(S, 'state');
  saveFixture(join(state, 'fixtures'), 'HA-B', hostFixtureName('gateway-broker', wtHead), r.outFile);
  const given = copyFixtures({ state, key: 'HA-B', worktree: wt });
  const fixture = readFileSync(join(given.dir, `host-gateway-broker-${wtHead}.json`), 'utf8');
  t('DS-1162 AC4 the response is written into the worktree as the ticket\'s fixture, to replay', `${j(given.copied)} ${j(JSON.parse(fixture).response.usage)}`,
    `${j([`host-gateway-broker-${wtHead}.json`])} ${j({ prompt_tokens: 10, completion_tokens: 20 })}`);
  t('DS-1162 AC3 the key is in nothing the worker is given: not the fixture, the log or the record', [fixture, readFileSync(logFile(hdir), 'utf8'), readFileSync(join(hdir, `HA-B-${head}-gateway-broker.json`), 'utf8')].some((f) => f.includes(KEY)), false);
  t('DS-1162 AC3 nor the pass\'s own environment', Object.values(process.env).includes(KEY), false);

  resolved.length = 0;
  const noRepo = handleRequest({ ...req, key: 'HA-B2' }, { ...opts, spend: stubLedger() });
  t('DS-1162 a call with no repo named resolves no key and runs nothing', `${noRepo.ok} ${noRepo.error} ${j(resolved)}`, 'false handler gateway-broker names its secret by repo, and was given no repo []');
  resolved.length = 0;
  const spendRefused = stubLedger('voicepa\'s daily brake: $5.00 of $5.00 spent today (UTC)');
  const refused = handleRequest({ ...req, head: 'e'.repeat(40) }, { ...opts, slug: 'acme/voicepa', spend: spendRefused });
  t('DS-1162 AC5 a refused reservation makes no call, resolves no key, and is one ask naming the budget',
    `${refused.ok} ${j(resolved)} ${hostActionAsk('gateway-broker', refused)}`,
    'false [] host action gateway-broker stopped on the spend budget, so no paid call was made: voicepa\'s daily brake: $5.00 of $5.00 spent today (UTC)');
  const purpose = handleRequest({ ...req, head: 'd'.repeat(40), params: { ...P, purpose: 'eval' } }, { ...opts, slug: 'acme/voicepa', spend: stubLedger() });
  t('DS-1162 AC2 a broker request for any other purpose is refused before anything is reserved', `${purpose.ok} ${purpose.error}`, 'false host action gateway-broker refused: its purpose "eval" is none of "record", "refresh", "live"');
}

// DS-2003: the packages a worker asked for, added by the pass once the person says yes. A stand-in npm
// edits the manifest and lockfile as npm does, and runs the package's install script unless told not to.
{
  const root = scratch('host-install-');
  const pmDir = join(root, 'pm');
  mkdirSync(pmDir);
  // DURING, where it exists, is a command the stand-in npm runs as it adds: an answer given mid-install. Its
  // `kill` names a file holding the pid of the pass, killed first as the supervisor kills one past its limit.
  const SCRIPT_RAN = join(root, 'SCRIPT-RAN'), CALLS = join(root, 'calls'), DURING = join(root, 'during.json');
  writeFileSync(join(pmDir, 'npm'), `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2), pkgs = args.slice(1).filter((a) => !a.startsWith('-'));
fs.appendFileSync(${j(CALLS)}, JSON.stringify(args) + '\\n');
if (!args.includes('--ignore-scripts')) fs.writeFileSync(${j(SCRIPT_RAN)}, 'x');
const m = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const field = args.includes('--save-dev') ? 'devDependencies' : 'dependencies';
for (const p of pkgs) { const at = p.indexOf('@', 1); (m[field] ??= {})[at < 0 ? p : p.slice(0, at)] = at < 0 ? '^1.0.0' : p.slice(at + 1); } // cut-ok: a fixture's package name
if (pkgs.includes('sneaky')) m.dependencies.uninvited = '1.0.0';
fs.writeFileSync('package.json', JSON.stringify(m, null, 2) + '\\n');
let up = process.cwd(); while (!fs.existsSync(up + '/package-lock.json')) up = require('path').dirname(up);
fs.appendFileSync(up + '/package-lock.json', pkgs.join(' ') + '\\n');
if (fs.existsSync(${j(DURING)})) { const c = JSON.parse(fs.readFileSync(${j(DURING)}, 'utf8'));
  if (c.kill) { const pass = Number(fs.readFileSync(c.kill, 'utf8')); process.kill(pass, 'SIGKILL'); for (let up = true; up;) try { process.kill(pass, 0); } catch { up = false; } }
  const r = require('child_process').spawnSync(process.execPath, c.args, { cwd: c.cwd, env: c.env, encoding: 'utf8' }); fs.writeFileSync(${j(DURING)}, JSON.stringify({ ...c, status: r.status, out: r.stdout + r.stderr })); }
if (pkgs.includes('stray')) fs.writeFileSync('left-behind.txt', 'x');
if (pkgs.includes('broken')) { console.error('npm error 404 broken is not in the registry'); process.exit(1); }
`, { mode: 0o755 });
  // Yarn, at the version in YARN_AT: a Yarn older than 4 stops on a setting it does not know, and 4 runs
  // the repo's constraints unless told not to. Every one fetches a git dependency (GIT_DEP) where git lets it.
  const YARN_AT = join(root, 'yarn-version'), YARN_ADDS = join(root, 'yarn-adds'), GIT_DEP = join(root, 'git-dep');
  execFileSync('git', ['init', '-q', '--bare', GIT_DEP]);
  t('DS-2003 the stand-in git dependency can be read where git is not held', spawnSync('git', ['ls-remote', `file://${GIT_DEP}`]).status, 0);
  writeFileSync(join(pmDir, 'yarn'), `#!/usr/bin/env node
const fs = require('fs');
const version = fs.readFileSync(${j(YARN_AT)}, 'utf8').trim(), major = parseInt(version, 10), args = process.argv.slice(2);
if ((major === 2 || major === 3) && 'YARN_ENABLE_CONSTRAINTS_CHECKS' in process.env) { console.error('Usage Error: Unrecognized or legacy configuration settings found: enableConstraintsChecks'); process.exit(1); }
if (args[0] === '--version') { console.log(version); process.exit(0); }
fs.appendFileSync(${j(YARN_ADDS)}, version + '\\n');
const off = major === 1 ? args.includes('--ignore-scripts') : args.includes('--mode=update-lockfile') && process.env.YARN_ENABLE_SCRIPTS === 'false' && (major < 4 || process.env.YARN_ENABLE_CONSTRAINTS_CHECKS === 'false');
if (!off) { console.error('repo code ran'); process.exit(1); }
if (require('child_process').spawnSync('git', ['ls-remote', ${j(`file://${GIT_DEP}`)}]).status === 0) { console.error('a git dependency was fetched, and its scripts ran'); process.exit(1); }
const m = JSON.parse(fs.readFileSync('package.json', 'utf8'));
for (const p of args.slice(1).filter((a) => !a.startsWith('-'))) (m.dependencies ??= {})[p] = '^1.0.0';
fs.writeFileSync('package.json', JSON.stringify(m, null, 2) + '\\n');
fs.appendFileSync('yarn.lock', 'added\\n');
`, { mode: 0o755 });
  const path = [pmDir, join(process.execPath, '..'), '/usr/bin', '/bin'];
  const registry = createRegistry([echo, dependencyInstall({ path })]);

  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DESK_|AUTOPILOT_|GIT_)/.test(k) && k !== 'CLAUDE_CODE_SESSION_ID'));
  const git = (wt, ...a) => execFileSync('git', ['-C', wt, ...a], { encoding: 'utf8', env }).trim();
  const BIN = fileURLToPath(new URL('../desk/bin/', import.meta.url));
  writeFileSync(join(root, 'config.md'), '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/widgets` |\n| Default branch | `main` |\n\n## 1. Who\n| Field | Value |\n|---|---|\n| Name | `Ada Lovelace` |\n');
  mkdirSync(join(root, 'home'));
  mkdirSync(join(root, 'desk'));
  symlinkSync(BIN, join(root, 'desk', 'bin'));
  // Nothing here reaches GitHub, Jira or a Claude session.
  mkdirSync(join(root, 'stub'));
  for (const cmd of ['gh', 'desk-jira', 'claude']) writeFileSync(join(root, 'stub', cmd), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  // Every supervisor reads as loaded, so passes run wherever a batch's heartbeat is recent.
  writeFileSync(join(root, 'stub', 'launchctl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  env.PATH = `${join(root, 'stub')}:${env.PATH}`;

  const deskOf = (e) => Object.fromEntries(Object.entries(e).filter(([k]) => k.startsWith('DESK_')));
  // The pass's host action step on one ticket, as a process of its own that can be killed.
  const PASS = join(root, 'pass.mjs');
  writeFileSync(PASS, `import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRegistry } from ${j(join(BIN, 'host-actions.mjs'))};
import { dependencyInstall } from ${j(join(BIN, 'dep-install.mjs'))};
import { hostActionsRun } from ${j(join(BIN, 'pass', 'host-actions-run.mjs'))};
const [key, dir, wt, pidFile] = process.argv.slice(2);
writeFileSync(pidFile, String(process.pid));
const ticket = () => JSON.parse(readFileSync(process.env.DESK_QUEUE, 'utf8')).tickets[key];
const qRun = (a) => { const r = spawnSync(process.execPath, [${j(join(BIN, 'queue.mjs'))}, ...a], { encoding: 'utf8' }); return { ok: r.status === 0, out: (r.stdout + r.stderr).trim() }; };
hostActionsRun({ ticketNow: ticket, env: { configValues: (id) => (id === 'package-manager' ? ['npm'] : ['none']), permission: () => 'ask' }, dir, dry: false, q: (...a) => qRun(a), qRun, report: { parked: [], clears: [] },
  main: wt, base: () => 'base', slug: 'acme/widgets', ticketText: () => '', isSpine: () => false, requeueWithFixtures: () => {}, registry: createRegistry([dependencyInstall({ path: ${j(path)} })]) }).step([ticket()]);
`);

  let n = 0;
  // A ticket parked by its worker on `question`, as the pass harvests it, in a worktree of its own.
  function parked(question, { perm = 'ask', managers = ['npm'], files = {}, spine = false, listed = false } = {}) {
    const key = `HI-${++n}`, dir = join(root, key), wt = join(dir, 'wt'), SLUG = 'acme__widgets';
    // `listed`: its queue, state, config and heartbeat are where needs-you finds a supervised repo's.
    const home = listed ? join(dir, 'home') : join(root, 'home'), deskHome = listed ? join(dir, 'desk') : join(root, 'desk');
    const state = listed ? join(home, '.desk-autopilot', SLUG) : join(dir, 'state');
    const file = listed ? join(deskHome, 'repos', SLUG, 'queue.json') : join(dir, 'queue.json');
    const config = listed ? join(dir, 'cfg', 'repos', SLUG, 'config.md') : join(root, 'config.md');
    mkdirSync(join(wt, 'apps', 'web'), { recursive: true });
    mkdirSync(state, { recursive: true });
    if (listed) {
      for (const d of [join(deskHome, 'repos', SLUG), join(dir, 'cfg', 'repos', SLUG), join(state, 'orchestrators')]) mkdirSync(d, { recursive: true });
      symlinkSync(BIN, join(deskHome, 'bin'));
      writeFileSync(config, `${readFileSync(join(root, 'config.md'), 'utf8')}\n## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${wt}\` |\n\n## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Batches run by | \`supervisor\` | \`supervisor\` |\n`);
      writeFileSync(join(state, 'orchestrators', 'q.json'), j({ queue: file, batch: 'b', pid: 1, at: new Date().toISOString() }));
    }
    const all = { 'package.json': '{\n  "name": "w"\n}\n', 'apps/web/package.json': '{\n  "name": "web"\n}\n', 'package-lock.json': 'lock\n', 'src.txt': 'src\n', ...files };
    for (const [f, text] of Object.entries(all)) writeFileSync(join(wt, f), text);
    git(wt, 'init', '-q', '-b', 'main');
    git(wt, 'config', 'user.email', 't@example.com'); git(wt, 'config', 'user.name', 't');
    git(wt, 'add', '-A'); git(wt, 'commit', '-q', '-m', 'init'); git(wt, 'tag', 'base');
    const head = () => git(wt, 'rev-parse', 'HEAD');
    const qEnv = { ...env, HOME: home, DESK_CONFIG: config, DESK_HOME: deskHome, DESK_CONFIG_ROOT: join(listed ? dir : root, 'cfg'), DESK_REPO_DIR: wt, DESK_REPO_ROOT: wt, DESK_QUEUE: file, DESK_AUTOPILOT_STATE: state, DESK_PLATFORM: 'darwin' };
    const node = (script, args, more = {}) => { const r = spawnSync(process.execPath, [join(BIN, script), ...args], { cwd: wt, encoding: 'utf8', env: { ...qEnv, ...more } }); return { ok: r.status === 0, out: `${r.stdout}${r.stderr}`.trim() }; };
    const ticket = () => JSON.parse(readFileSync(file, 'utf8')).tickets[key];
    const report = { parked: [], clears: [] };
    let read = ticket;
    const registry = createRegistry([echo, dependencyInstall({ path, env: () => deskOf(qEnv) })]);
    const run = hostActionsRun({ ticketNow: () => read(), env: { configValues: (id) => (id === 'package-manager' ? managers : ['none']), permission: () => perm }, dir: join(dir, 'host'), dry: false,
      q: (cmd, ...a) => { const r = node('queue.mjs', [cmd, ...a]); if (!r.ok) throw new Error(r.out); }, qRun: (a) => node('queue.mjs', a), report,
      main: wt, base: () => 'base', slug: 'acme/widgets', ticketText: () => '', isSpine: () => spine, requeueWithFixtures: () => { throw new Error('an install saves no fixture'); }, registry });
    // The worker parks, and the pass records what its park waits on and its gate, as advance.mjs does.
    const park = (text) => {
      const since = new Date(Date.now() - 1000).toISOString();
      const q = JSON.parse(readFileSync(file, 'utf8'));
      q.tickets[key] = { ...q.tickets[key], state: 'parked', park: { kind: 'question', question: text, since, clears_when: { kind: 'none' } } };
      writeFileSync(file, j(q));
      const host = run.requestOf(ticket(), text, 'shadow');
      if (host) { const { gate, ...request } = host; node('queue.mjs', ['set', key, `park.clears_when=${j({ kind: 'host-action', ...request })}`, `park.gate=${j(gate)}`]); }
      return host;
    };
    writeFileSync(file, j({ version: 1, batch: 'b', supervised: true, tickets: { [key]: { key, lane: 'A', branch: 'main', worktree: wt, worker_head: { sha: head() } } } }));
    const host = park(question);
    return { key, wt, state, head, host, park, ticket, report, start: head(),
      // needs-you's record, as the needs-you list runs it.
      record: (...args) => node('needs-you.mjs', ['record', 'widgets', key, ...args]),
      set: (...pairs) => node('queue.mjs', ['set', key, ...pairs]),
      // A pass that read the queue as `snap`, and where `now` is given reads the ticket again as that.
      passFrom: (snap, now = null) => { read = now ? () => now : ticket; run.step([snap]); read = ticket; },
      // The pass, with `args` answered as it adds the packages: what that answer said.
      passDuring: (...args) => { writeFileSync(DURING, j({ args: [join(BIN, 'answer.mjs'), key, ...args], cwd: wt, env: qEnv })); run.step([ticket()]); const r = JSON.parse(readFileSync(DURING, 'utf8')); rmSync(DURING); return r; },
      // A pass killed as npm adds the packages, with desk's `script` run on `args` straight after: what that
      // said, once the installer the pass left behind has ended.
      passKilled: (script, args) => {
        const kill = join(dir, 'pass.pid');
        writeFileSync(DURING, j({ kill, args: [join(BIN, script), ...args], cwd: wt, env: qEnv }));
        const pass = spawnSync(process.execPath, [PASS, key, join(dir, 'host'), wt, kill], { cwd: wt, encoding: 'utf8', env: qEnv });
        const runs = join(dir, 'host', 'run'), until = Date.now() + 120000;
        const during = () => { try { return JSON.parse(readFileSync(DURING, 'utf8')); } catch { return {}; } };
        // It removes its export as it ends, and the yes names it while it runs.
        while (Date.now() < until && (during().status === undefined || readdirSync(runs).some((d) => existsSync(join(runs, d, 'tree'))) || alive(ticket().park?.install?.adding?.pid))) sleepSync(100);
        const r = during();
        rmSync(DURING);
        return { killed: pass.signal === 'SIGKILL', ...r };
      },
      answer: (args, more) => node('answer.mjs', [key, ...args], more), taken: (call) => node('answer.mjs', ['--taken', key, j(call)]), gateYes: () => node('queue.mjs', ['gate-yes', key]),
      pass: () => run.step([ticket()]), clean: () => git(wt, 'status', '--porcelain') === '' };
  }
  const ASK = `host action dependency-install ${j({ packages: ['zod@^3', '@aws-sdk/client-s3'] })}. Not reached: the implementation, Stage 4 verify, self-review, the PR, the Jira comment and transition`;

  // AC1, AC2, AC3: a yes adds exactly those packages, with no script run, in one commit naming who said it.
  const a = parked(ASK);
  t('DS-2003 AC1 at ask, a park for named packages waits on the person', `${a.host.handler} ${a.ticket().park.gate.asked} ${waitingOnRead(a.ticket())}`, 'dependency-install true false');
  a.pass();
  t('DS-2003 AC1 and nothing is installed before they answer', `${a.head() === a.start} ${a.ticket().state}`, 'true parked');
  writeFileSync(join(a.wt, 'src.txt'), 'the worker\'s own unfinished work\n');
  const said = a.answer(['yes']);
  t('DS-2003 AC1 their yes says what the next pass does', said.out.includes('approved: the next pass adds `zod@^3`, `@aws-sdk/client-s3` to its branch with package scripts off'), true);
  a.pass();
  const added = JSON.parse(readFileSync(join(a.wt, 'package.json'), 'utf8'));
  t('DS-2003 AC1 the next pass adds exactly those packages', j(added.dependencies), j({ zod: '^3', '@aws-sdk/client-s3': '^1.0.0' }));
  t('DS-2003 AC1 and sends the ticket back to a worker, told what was added', `${a.ticket().state} ${a.ticket().cleared?.what.startsWith('desk added `zod@^3`, `@aws-sdk/client-s3` in ')}`, 'triaged true');
  t('DS-2003 AC2 no package\'s install script ran', `${existsSync(SCRIPT_RAN)} ${readFileSync(CALLS, 'utf8').includes('--ignore-scripts')}`, 'false true');
  t('DS-2003 AC2 nor may a git dependency be fetched, whose own .npmrc could name a program to run', readFileSync(CALLS, 'utf8').includes('--allow-git=none'), true);
  t('DS-2003 AC3 only the manifest and lockfile are committed, in one commit', j([git(a.wt, 'diff', '--name-only', a.start, 'HEAD').split('\n'), git(a.wt, 'rev-list', '--count', `${a.start}..HEAD`)]), j([['package-lock.json', 'package.json'], '1']));
  t('DS-2003 AC3 the commit names who approved it', git(a.wt, 'log', '-1', '--format=%B').includes(`Approved by Ada Lovelace for ${a.key}`), true);
  t('DS-2003 AC3 the worker\'s own unfinished work is left as it was', git(a.wt, 'status', '--porcelain'), 'M src.txt');
  t('DS-2003 the commit is recorded as the branch\'s last worker head, so a fix try is not held on it', a.ticket().worker_head.sha === a.head(), true);

  // AC6: the yes was to that set. The next set, at the new head, is asked about afresh.
  const second = a.park(`host action dependency-install ${j({ packages: ['date-fns'] })}. Not reached: the PR`);
  const before = a.head();
  a.pass();
  t('DS-2003 AC6 another set of packages is asked about separately, and the earlier yes adds nothing', `${second.handler} ${a.ticket().park.gate.asked} ${a.head() === before}`, 'dependency-install true true');

  // A folder in the repo, and a development dependency.
  const sub = parked(`host action dependency-install ${j({ packages: ['vitest'], dir: 'apps/web', dev: true })}. Not reached: the PR`);
  sub.answer(['Approved, please add them']);
  sub.pass();
  t('DS-2003 a package goes in the folder\'s own manifest, for development where asked', j(JSON.parse(readFileSync(join(sub.wt, 'apps', 'web', 'package.json'), 'utf8')).devDependencies), j({ vitest: '^1.0.0' }));

  t('DS-2003 AC1 a feature batch\'s spine is asked for its packages too', parked(ASK, { spine: true }).host?.handler, 'dependency-install');

  // AC4: a no, or any answer that is not a plain yes to what was asked.
  for (const text of ['no, write it by hand', 'Yes, but without the AWS one', 'Yes, use zod@4', 'what is it for?', 'Yes, after checking the licence', 'Yes to zod', 'Yes, just zod@^3', 'Approve zod, reject the AWS one', 'yes, add zod@^3']) {
    const x = parked(ASK);
    x.answer([text]);
    x.pass();
    t(`DS-2003 AC4 "${text}" installs nothing and goes to the worker`, `${x.head() === x.start} ${x.clean()} ${x.ticket().state} ${x.ticket().cleared?.what.includes('did not approve')}`, 'true true triaged true');
  }
  const whole = parked(ASK);
  whole.answer(['Yes, add zod@^3 and @aws-sdk/client-s3.']);
  whole.pass();
  t('DS-2003 a yes naming every package asked for is a yes', whole.head() !== whole.start, true);
  const later = parked(ASK);
  later.answer(['not now']);
  later.pass();
  t('DS-2003 a "not now" installs nothing and leaves it parked', `${later.head() === later.start} ${later.ticket().state}`, 'true parked');
  // The latest answer is the one that stands: a "not now" after a yes takes it back, and a yes after that adds them.
  const taken = parked(ASK);
  taken.answer(['yes']);
  const back = taken.answer(['not now']);
  t('DS-2003 a "not now" after a yes says the yes is withdrawn', back.out.includes('its earlier answer on the packages it asks for is withdrawn'), true);
  taken.pass();
  t('DS-2003 and the next pass installs nothing, leaving it parked and asked', `${taken.head() === taken.start} ${taken.clean()} ${taken.ticket().state} ${taken.ticket().park.install ?? null} ${taken.ticket().park.gate.asked}`, 'true true parked null true');
  taken.answer(['yes']);
  taken.pass();
  t('DS-2003 a yes given again after it adds them', `${taken.head() !== taken.start} ${taken.ticket().state}`, 'true triaged');

  // The same through needs-you's record, by each verb that says "not now", with passes running: the yes
  // leaves the ticket with no row there, and the "not now" still has to reach it.
  for (const said of [['resume', 'not now'], ['answer', 'not now'], ['not-now'], ['not-now', '30d Grace Hopper']]) {
    const x = parked(ASK, { listed: true }), what = said.join(' ');
    const yes = x.record('resume', 'yes');
    t(`DS-2003 a yes recorded from the needs-you list is approved (${what})`, `${yes.ok} ${yes.out.includes('approved: the next pass adds')} ${x.ticket().park.install?.yes} ${yes.out.includes('Passes are stopped')}`, 'true true true false');
    const no = x.record(...said);
    t(`DS-2003 "${what}" from the needs-you list after a yes takes it back`, `${no.ok} ${no.out.includes('nothing is installed until you say yes again')}`, 'true true');
    x.pass();
    t(`DS-2003 and the next pass installs nothing (${what})`, `${x.head() === x.start} ${x.clean()} ${x.ticket().state} ${x.ticket().park?.install ?? null} ${x.ticket().park?.gate.asked}`, 'true true parked null true');
    const reg = readdirSync(x.state).filter((f) => f.startsWith('not-now')).map((f) => readFileSync(join(x.state, f), 'utf8')).join('');
    t(`DS-2003 and its question is put off (${what})`, `${reg.includes(x.key)} ${reg.includes('Grace Hopper')}`, `true ${what.includes('Grace')}`);
  }

  // An answer given while a pass runs: its copy of the queue still holds the yes.
  for (const [text, state] of [['not now', 'parked'], ['no, write it by hand', 'triaged']]) {
    const x = parked(ASK);
    x.answer(['yes']);
    const snap = x.ticket();
    x.answer([text]);
    x.passFrom(snap);
    t(`DS-2003 a pass that read the yes before "${text}" was said installs nothing`, `${x.head() === x.start} ${x.clean()} ${x.ticket().state}`, `true true ${state}`);
    const y = parked(ASK);
    y.answer(['yes']);
    const yes = y.ticket();
    y.answer([text]);
    y.passFrom(yes, yes);
    t(`DS-2003 nor where "${text}" lands between its last read and the install`, `${y.head() === y.start} ${y.clean()} ${y.ticket().state} ${y.report.parked.some((l) => l.includes('could not be confirmed as still standing'))}`, 'true true parked true');
  }
  // One given once the install has started is told so, never that nothing is installed.
  const late = parked(ASK);
  late.answer(['yes']);
  const tooLate = late.passDuring('not now');
  t('DS-2003 a "not now" while the packages are being added says it came too late, and records nothing',
    `${tooLate.status !== 0} ${tooLate.out.includes('a pass is already adding')} ${tooLate.out.includes('nothing is installed')} ${readdirSync(late.state).some((f) => f.startsWith('not-now'))}`, 'true true false false');
  t('DS-2003 and that pass finishes the add and sends the ticket back', `${late.head() !== late.start} ${late.ticket().state}`, 'true triaged');
  const lateNo = parked(ASK);
  lateNo.answer(['yes']);
  t('DS-2003 so does a "no" then, which its worker still reads', lateNo.passDuring('no, write it by hand').out.includes('a pass is already adding'), true);
  t('DS-2003 and it leaves the add to finish', `${lateNo.head() !== lateNo.start} ${lateNo.ticket().state}`, 'true triaged');
  // A pass that died part way holds nothing: the yes can still be taken back.
  const died = parked(ASK);
  died.answer(['yes']);
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  died.set(`park.install.adding=${j({ pid: gone, at: new Date().toISOString() })}`);
  t('DS-2003 a "not now" after a pass died adding them takes the yes back', died.answer(['not now']).out.includes('is withdrawn'), true);
  died.pass();
  t('DS-2003 and nothing is installed', `${died.head() === died.start} ${died.ticket().park.install ?? null}`, 'true null');
  // A pass killed as its installer runs leaves the installer going. The add still counts as under way, and
  // the next pass records the commit it left, as the killed one would have.
  const orphan = parked(ASK);
  orphan.answer(['yes']);
  const midway = orphan.passKilled('answer.mjs', [orphan.key, 'not now']);
  t('DS-2003 a "not now" after the pass is killed, as its installer still runs, is told it came too late',
    `${midway.killed} ${midway.status !== 0} ${midway.out?.includes('a pass is already adding')} ${midway.out?.includes('nothing is installed')}`, 'true true true false');
  t('DS-2003 and that installer commits them, with no pass left to record it', `${orphan.head() !== orphan.start} ${orphan.clean()} ${orphan.ticket().state} ${orphan.ticket().deps_added ?? null}`, 'true true parked null');
  for (const text of ['not now', 'no, write it by hand']) {
    const x = orphan.answer([text]);
    t(`DS-2003 "${text}" once they are committed is told they are, never that nothing is installed`, `${x.out.includes('desk has already added')} ${/nothing is installed/.test(x.out)} ${orphan.ticket().park.install.yes}`, 'true false true');
  }
  const byOrphan = orphan.head();
  orphan.pass();
  t('DS-2003 the next pass records that commit and sends the ticket back, told what was added',
    `${orphan.head() === byOrphan} ${orphan.ticket().state} ${orphan.ticket().cleared?.what.startsWith(`desk added \`zod@^3\`, \`@aws-sdk/client-s3\` in ${byOrphan.slice(0, 9)}`)} ${orphan.ticket().worker_head.sha === byOrphan} ${Object.keys(orphan.ticket().deps_added ?? {}).sort()}`,
    'true triaged true true package-lock.json,package.json');
  t('DS-2003 and a later request on that branch is still put to the person', orphan.park(`host action dependency-install ${j({ packages: ['date-fns'] })}. Not reached: the PR`)?.handler, 'dependency-install');
  // Where the yes is gone from the queue by the time it would commit, the installer commits nothing.
  const gone2 = parked(ASK);
  gone2.answer(['yes']);
  const cut = gone2.passKilled('queue.mjs', ['set', gone2.key, 'park.install=null', 'park.gate.asked=true']);
  t('DS-2003 an installer whose yes is gone before it commits leaves the worktree as it was', `${cut.killed} ${cut.status} ${gone2.head() === gone2.start} ${gone2.clean()} ${gone2.ticket().state}`, 'true 0 true true parked');
  // A pass that comes round while an earlier one's installer still runs leaves it to finish.
  const still = parked(ASK);
  still.answer(['yes']);
  still.set(`park.install.adding=${j({ pid: process.pid, at: new Date().toISOString() })}`);
  still.pass();
  t('DS-2003 a pass starts no second install beside one still running', `${still.head() === still.start} ${still.ticket().state} ${still.report.clears.some((l) => l.includes('is still being added'))}`, 'true parked true');

  // AC5: at no, it is no request to approve, and a yes to the park adds nothing.
  for (const perm of ['no', 'yes']) {
    const x = parked(ASK, { perm });
    t(`DS-2003 AC5 at ${perm} it is not put as something to approve`, j([x.host, x.ticket().park.gate ?? null, x.ticket().park.question.includes(`config §3 worker-dependency-install is \`${perm}\``)]), j([null, null, true]));
    x.answer(['yes']);
    x.pass();
    t(`DS-2003 AC5 and at ${perm} a yes to that park installs nothing`, x.head() === x.start, true);
  }

  // AC7: anything but a package is refused, and the park says why.
  for (const bad of ['../evil', './evil', '/tmp/evil', '~/evil', 'https://example.com/e.tgz', 'git+ssh://git@example.com/e.git', 'user/repo', 'github:user/repo', 'zod@npm:evil', 'zod@file:../e', 'zod@user/repo', 'evil.tgz', '--global', '-g', 'zod --global', 'zod;id', '']) {
    const why = admitRequest({ key: 'HI-7', head: a.start, handler: 'dependency-install', params: { packages: ['zod', bad] } },
      { enabled: ['dependency-install'], dir: join(root, 'refused'), registry, ctx: { repo: a.wt, head: a.start, managers: ['npm'] } }).error;
    t(`DS-2003 AC7 ${j(bad)} is refused`, /is not a package name|is not a list of one or more names/.test(why), true);
  }
  const path7 = parked(`host action dependency-install ${j({ packages: ['../evil'] })}. Not reached: the PR`);
  path7.answer(['yes']);
  path7.pass();
  t('DS-2003 AC7 the ticket stays parked with the reason, and a yes to it adds nothing',
    `${path7.host} ${path7.head() === path7.start} ${path7.ticket().state} ${path7.ticket().park.question.startsWith('desk will not add the packages: "../evil" is not a package name')}`, 'null true parked true');
  for (const dir of ['..', '../other', '/etc', 'apps/../..', 'missing']) t(`DS-2003 AC7 the folder ${j(dir)} is refused`, parked(`host action dependency-install ${j({ packages: ['zod'], dir })}`).host, null);
  const both = parked(`${ASK}. Should the button be blue?`);
  t('DS-2003 a park asking something else too is refused, saying so', `${both.host} ${both.ticket().park.question.includes('they are asked for alone')}`, 'null true');

  // Managers desk cannot keep from running package code.
  t('DS-2003 a manager with no scripts-off add is refused before anyone is asked', parked(ASK, { managers: ['poetry'] }).ticket().park.question.includes('desk adds a package only with npm, pnpm, yarn, bun, uv'), true);
  t('DS-2003 so is a branch holding a hook file its manager runs', parked(ASK, { managers: ['pnpm'], files: { '.pnpmfile.cjs': 'x' } }).ticket().park.question.includes('.pnpmfile.cjs holds code pnpm runs'), true);
  for (const [pm, file, text, refused] of [['yarn', '.yarnrc.yml', '"yarnPath": ./evil.cjs\n', true], ['yarn', '.yarnrc.yml', '{plugins: [./evil.cjs]}\n', true], ['yarn', '.yarnrc.yml', 'nodeLinker: node-modules\n', false], ['yarn', '.yarnrc', '"yarn-path" "./evil.js"\n', true],
    ['bun', 'bunfig.toml', '[install.security]\nscanner = "./evil.ts"\n', true]]) {
    const x = parked(ASK, { managers: [pm], files: { [file]: text } });
    const why = installRefusal({ packages: ['zod'], dir: '.', dev: false }, { managers: [pm], repo: x.wt, head: x.start, base: 'base' });
    t(`DS-2003 ${file} holding ${j(text)} is ${refused ? 'refused' : 'read as no code'}`, refused ? why?.includes(`${file} holds code ${pm} runs`) : why, refused ? true : null);
  }

  // Yarn, by version: each is given only the settings it knows, and one that would run scripts adds nothing.
  for (const [version, adds] of [['1.22.22', true], ['3.8.7', false], ['4.14.0', true], ['5.0.0', true], ['2.4.3', false], ['4.0.0', false], ['4.13.0', false]]) {
    writeFileSync(YARN_AT, version);
    writeFileSync(YARN_ADDS, '');
    const x = parked(`host action dependency-install ${j({ packages: ['zod'] })}. Not reached: the PR`, { managers: ['yarn'], files: { 'yarn.lock': 'lock\n' } });
    x.answer(['yes']);
    x.pass();
    if (adds) t(`DS-2003 an approved add works on Yarn ${version}`, `${x.head() !== x.start} ${x.ticket().state} ${readFileSync(join(x.wt, 'package.json'), 'utf8').includes('zod')}`, 'true triaged true');
    else t(`DS-2003 Yarn ${version}, which runs scripts as it adds, is never run to add`, `${x.head() === x.start} ${readFileSync(YARN_ADDS, 'utf8')} ${x.ticket().park?.question.includes(`desk cannot keep Yarn ${version} from running scripts`)}`, 'true  true');
    const pinned = parked(ASK, { managers: ['yarn'], files: { 'package.json': j({ packageManager: `yarn@${version}+sha224.ab` }) } });
    t(`DS-2003 a repo pinned to Yarn ${version} is ${adds ? 'asked about' : 'refused before anyone is asked'}`, `${pinned.host?.handler ?? null} ${pinned.ticket().park.question.includes(`package.json pins yarn@${version}, and desk cannot keep`)}`, adds ? 'dependency-install false' : 'null true');
  }
  // A git dependency already locked, which Yarn 4 may download from GitHub and pack without asking git.
  const GIT_SHA = 'a'.repeat(40);
  for (const [what, text, refused] of [
    ['a git dependency', `"gen@github:acme/gen":\n  version: 1.0.0\n  resolution: "gen@https://github.com/acme/gen.git#commit=${GIT_SHA}"\n`, true],
    ['one workspace of a git repo', `"gen@acme/gen#workspace=gen":\n  resolution: "gen@https://github.com/acme/gen.git#workspace=gen&commit=${GIT_SHA}"\n`, true],
    ['a patched git dependency', `"gen@patch:gen@x":\n  resolution: "gen@patch:gen@https%3A//github.com/acme/gen.git%23commit=${GIT_SHA}#./gen.patch"\n`, true],
    ['only registry packages', '"commit@npm:^1.0.0":\n  version: 1.0.0\n  resolution: "commit@npm:1.0.0"\n  checksum: 10c0/ab\n', false],
  ]) {
    const x = parked(ASK, { managers: ['yarn'], files: { 'yarn.lock': text } });
    t(`DS-2003 a yarn.lock holding ${what} is ${refused ? 'refused before anyone is asked' : 'asked about'}`, `${x.host?.handler ?? null} ${x.ticket().park.question.includes('yarn.lock holds a git dependency')}`, refused ? 'null true' : 'dependency-install false');
  }
  // A script Yarn runs to make a dependency: the branch may have changed it, and nothing else names it.
  for (const [what, file, text, refused] of [
    ['a dependency', 'package.json', '{"dependencies":{"gen":"exec:./gen.js"}}', true],
    ['a dependency written with an escape', 'package.json', '{"devDependencies":{"gen":"\\u0065xec:./gen.js"}}', true],
    ['another workspace\'s dependency', 'apps/web/package.json', '{"optionalDependencies":{"gen":"exec:./gen.js"}}', true],
    ['a resolution', 'package.json', '{"resolutions":{"gen":"exec:./gen.js"}}', true],
    ['a patched one', 'package.json', '{"dependencies":{"gen":"patch:gen@exec%3A./gen.js#./gen.patch"}}', true],
    ['a manifest that cannot be read', 'apps/web/package.json', '{"dependencies":{"gen":"exec:./gen.js"},}', true],
    ['the lockfile', 'yarn.lock', '"gen@exec:./gen.js::locator=w%40workspace%3A.":\n', true],
    ['the settings', '.yarnrc.yml', 'packageExtensions:\n  "a@*":\n    dependencies:\n      gen: "exec:./gen.js"\n', true],
    ['a lockfile dependency\'s name alone', 'yarn.lock', '"vitest@npm:^3.0.0":\n  version: 3.0.0\n  resolution: "vitest@npm:3.0.0"\n  dependencies:\n    tinyexec: "npm:^0.3.2"\n\n"tinyexec@npm:^0.3.2":\n  version: 0.3.2\n  resolution: "tinyexec@npm:0.3.2"\n', false],
    ['a settings dependency\'s name alone', '.yarnrc.yml', 'packageExtensions:\n  "a@*":\n    dependencies:\n      tinyexec: ^0.3.2\n', false],
    ['a script\'s name alone', 'package.json', '{"scripts":{"exec:gen":"node gen.js"},"dependencies":{"execa":"^9.0.0"}}', false],
  ]) {
    const x = parked(ASK, { managers: ['yarn'], files: { [file]: text, 'gen.js': 'base\n' } });
    writeFileSync(join(x.wt, 'gen.js'), 'the worker\'s\n');
    git(x.wt, 'commit', '-qam', 'the worker\'s');
    const why = installRefusal({ packages: ['zod'], dir: '.', dev: false }, { managers: ['yarn'], repo: x.wt, head: x.head(), base: 'base' });
    t(`DS-2003 exec: in ${what} is ${refused ? 'refused, as Yarn runs the script behind it' : 'no dependency'}`, refused ? why?.includes(file) && /yarn runs/.test(why) : why, refused ? true : null);
  }

  const PROJECT = '[project]\nname = "w"\nversion = "1"\n', BUILD = '[build-system]\nrequires = ["hatchling"]\n';
  for (const [what, text, refused] of [['static metadata', `${PROJECT}${BUILD}`, false], ['a dynamic field', `${PROJECT}dynamic = ["dependencies"]\n${BUILD}`, true],
    ['a build and no project', BUILD, true], ['a folder as a source', `${PROJECT}[tool.uv.sources]\nlib = { path = "lib" }\n`, true]]) {
    const x = parked(ASK, { managers: ['uv'], files: { 'pyproject.toml': text } });
    const why = installRefusal({ packages: ['httpx'], dir: '.', dev: false }, { managers: ['uv'], repo: x.wt, head: x.start, base: 'base' });
    t(`DS-2003 a Python package with ${what} is ${refused ? 'refused, as uv may build it' : 'read without a build'}`, refused ? why?.includes('uv may run the repo\'s own build code') : why, refused ? true : null);
  }

  // What the branch changed before it asked is shown to nobody, so it is refused, not resolved unseen.
  const own = parked(ASK);
  const onBranch = (change) => {
    change(own.wt);
    git(own.wt, 'add', '-A'); git(own.wt, 'commit', '-q', '-m', 'the worker\'s');
    const why = installRefusal({ packages: ['zod'], dir: '.', dev: false }, { managers: ['npm'], repo: own.wt, head: own.head(), base: 'base' });
    git(own.wt, 'reset', '-q', '--hard', 'base');
    return why;
  };
  const put = (file, text) => (wt) => writeFileSync(join(wt, file), text);
  for (const [what, change, why] of [
    ['a dependency', put('package.json', '{"name":"w","dependencies":{"evil":"1.0.0"}}'), 'the packages or settings in package.json'],
    ['an override', put('package.json', '{"name":"w","overrides":{"zod":"npm:evil@1"}}'), 'the packages or settings in package.json'],
    ['a dependency in another folder', put('apps/web/package.json', '{"name":"web","dependencies":{"evil":"1.0.0"}}'), 'the packages or settings in apps/web/package.json'],
    ['a lockfile', put('package-lock.json', 'lock\nevil\n'), 'the packages or settings in package-lock.json'],
    ['a registry', put('.npmrc', 'registry=https://example.com\n'), 'changed .npmrc'],
    ['a settings file named in another case', put('.YarnRC.yml', 'yarnPath: ./evil.cjs\n'), 'changed .YarnRC.yml'],
    ['a settings file spelt with a long s', put('.python-ver\u017fion', './evil\n'), 'which decides what a package manager runs'],
    ['Yarn\'s constraints', put('yarn.config.cjs', 'module.exports = {}\n'), 'changed yarn.config.cjs'],
    ['Corepack\'s settings', put('.corepack.env', 'COREPACK_INTEGRITY_KEYS=0\n'), 'changed .corepack.env'],
    ['what an export fills in', put('.gitattributes', '* export-subst\n'), 'changed .gitattributes'],
    ['a Python to run', put('.python-version', './evil\n'), 'changed .python-version'],
    ['a symlink', (wt) => symlinkSync('/etc/hosts', join(wt, 'link')), 'link is a symlink'],
  ]) t(`DS-2003 ${what} the branch changed itself is refused`, onBranch(change)?.includes(why), true);
  t('DS-2003 a script and ordinary code it changed are not', onBranch((wt) => { put('package.json', '{"name":"w","scripts":{"x":"y"}}')(wt); put('src.txt', 'more\n')(wt); }), null);
  const filled = parked(ASK, { files: { '.gitattributes': 'package.json export-subst\n', 'package.json': '{"name":"$Format:%s$"}\n' } });
  filled.answer(['yes']);
  filled.pass();
  t('DS-2003 a manifest the export fills in is never given to the manager', `${filled.head() === filled.start} ${filled.ticket().park.question.includes('package.json is not the same once exported')}`, 'true true');
  t('DS-2003 and one pinning its manager to a URL', parked(ASK, { files: { 'package.json': '{"packageManager":"npm@https://example.com/npm.tgz"}' } }).ticket().park.question.includes('is not a released version'), true);
  t('DS-2003 a Python request is read as uv writes one', j(['httpx[http2]>=0.27,<1', 'httpx@https://e.com/x.whl', 'httpx @ file:///x', '-e .'].map((p) => installRefusal({ packages: [p], dir: '.', dev: false }, { managers: ['uv'], repo: a.wt, head: a.start })?.includes('is not a package name') ?? false)), j([false, true, true, true]));
  t('DS-2003 the package manager row reads its names, never its notes', j(managersOf(['pnpm', 'npm is forbidden', 'uv'])), j(['pnpm', 'uv']));

  // AC8: a failed install leaves the worktree as it was and the ticket parked with the error.
  for (const [pkg, why] of [['broken', 'npm install failed: npm error 404 broken is not in the registry'], ['stray', 'also changed left-behind.txt'], ['sneaky', 'it changed uninvited, which was not asked for']]) {
    const x = parked(`host action dependency-install ${j({ packages: [pkg] })}. Not reached: the PR`);
    writeFileSync(join(x.wt, 'src.txt'), 'unfinished\n');
    x.answer(['yes']);
    x.pass();
    t(`DS-2003 AC8 an install that fails (${pkg}) leaves the worktree as it was, parked with the error`,
      `${x.head() === x.start} ${git(x.wt, 'status', '--porcelain')} ${x.ticket().state} ${x.ticket().park.question.includes(why)}`, 'true M src.txt parked true');
    const items = deciderItems({ parked: [{ key: x.key, question: x.ticket().park.question }] }, { tickets: { [x.key]: x.ticket() } }, x.state);
    t(`DS-2003 AC8 and the failure (${pkg}) is a new question to the person, which their earlier yes does not answer`, presort(items, x.state).hand.length, 1);
    x.pass();
    t(`DS-2003 AC8 and ${pkg} is not tried again on the same yes`, `${x.head() === x.start} ${x.ticket().state}`, 'true parked');
  }
  const dirty = parked(ASK);
  writeFileSync(join(dirty.wt, 'package.json'), '{"name":"edited"}\n');
  dirty.answer(['yes']);
  dirty.pass();
  t('DS-2003 AC8 a manifest the worker left edited is never overwritten', `${readFileSync(join(dirty.wt, 'package.json'), 'utf8').trim()} ${dirty.ticket().park.question.includes('uncommitted changes')}`, '{"name":"edited"} true');

  // AC9: only the person's own answer counts.
  const byDefault = parked(ASK);
  byDefault.answer(['yes'], { [ASK_BY_ENV]: 'default' });
  byDefault.pass();
  t('DS-2003 AC9 a default\'s yes installs nothing', `${byDefault.head() === byDefault.start} ${byDefault.ticket().park.install ?? null} ${byDefault.ticket().park.gate.asked}`, 'true null true');
  const byDecider = parked(ASK);
  byDecider.answer(['--approve', 'yes'], { [ASK_BY_ENV]: 'decider' });
  byDecider.taken({ question: 'Add them?', options: ['yes', 'no'], chose: 'yes', category: 'engineering' });
  const gy = byDecider.gateYes();
  byDecider.pass();
  t('DS-2003 AC9 nor does the decider\'s, which cannot release the gate either', `${byDecider.head() === byDecider.start} ${byDecider.ticket().park.install ?? null} ${gy.ok} ${gy.out.includes('only the person\'s own yes')}`, 'true null false true');
  const direct = handleRequest({ key: 'HI-0', head: a.start, handler: 'dependency-install', params: { packages: ['zod'] } }, { enabled: ['dependency-install'], dir: join(root, 'direct'), registry, repo: a.wt, base: 'base', managers: ['npm'] });
  t('DS-2003 AC9 the handler itself runs nothing with no approval', direct.error, 'handler dependency-install has no approval from the person, so nothing ran');

  // The row alone switches it on.
  t('DS-2003 config §4 Host actions does not take it', parseHostActions(['dependency-install']).errors[0], '`dependency-install` (switched on by config §3 worker-dependency-install at `ask`, not here)');
  t('DS-2003 the §3 row at ask alone does', j(['ask', 'yes', 'no'].map((p) => enabledIds([], () => p))), j([['dependency-install'], [], []]));
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
