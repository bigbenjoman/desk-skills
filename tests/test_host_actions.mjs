// suite: host-actions (§4 Host actions: the handler registry, its config row, and how the pass runs a request)
// layer: L2
import { readFileSync, writeFileSync, existsSync, mkdirSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REGISTRY, DESK_CODE, createRegistry, parseHostActions, checkParams, hostActionPark, checkRequest, spawnRefusal, runHandler,
  handleRequest, logFile, actionRecord, saveActionFixture,
} from '../desk/bin/host-actions.mjs';
import { ROWS, checkRow } from '../desk/bin/config-schema.mjs';
import { waitingOnRead } from '../desk/bin/batch-state.mjs';
import { describeCond } from '../desk/bin/clears-when.mjs';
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
const cred = { id: 'fixture-cred', capability: 'capped-call', bins: ['node'], params: { n: { type: 'integer', min: 1, max: 3 } }, run: (p) => ({ bin: 'node', args: [join(code, 'whoami.mjs'), String(p.n)], env: { FAKE_TOKEN: FAKE } }) };
const reg = createRegistry([echo, cred]);

t('desk ships no production handler yet', j(REGISTRY.ids()), '[]');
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
  t('AC1 config is read through the row, refusing an unknown id', checkRow(entry, ['nope']).errors[0]?.error.includes('`nope` (desk has no host action handler of that id)'), true);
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
  const saved = saveActionFixture(join(dir, 'fixtures'), 'HA-4', 'fixture-echo', r.out);
  t('its output is saved as the ticket\'s host-<id>.json fixture', `${saved.endsWith('/HA-4/host-fixture-echo.json')} ${readFileSync(saved, 'utf8') === r.out}`, 'true true');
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
  try { r = handleRequest({ key: 'HA-5', head: 'h5', handler: 'fixture-cred', params: { n: 2 } }, { enabled: ['fixture-cred'], dir, registry: reg, deskCode: code }); }
  finally { for (const [k, v] of Object.entries(was)) { if (v == null) delete process.env[k]; else process.env[k] = v; } }
  const seen = JSON.parse(r.out);
  t('AC5 the credential handler ran with its credential', `${r.ok} ${seen.token === FAKE}`, 'true true');
  t('AC5 in a fresh folder the pass owns, never a repo path', realpathSync(seen.cwd).startsWith(realpathSync(dir)), true);
  t('AC5 with only the fixed environment: no NODE_OPTIONS, NODE_PATH or inherited PATH', j(seen.keys.filter((k) => !['__CF_USER_TEXT_ENCODING'].includes(k))), j(['FAKE_TOKEN', 'HOME', 'LANG', 'PATH']));
  t('AC5 so nothing from the worker tree was loaded', existsSync(join(worker, 'PWNED')), false);

  const fromTree = { ...cred, id: 'fixture-tree', run: () => ({ bin: 'node', args: [join(worker, 'run.mjs')], env: { FAKE_TOKEN: FAKE } }) };
  t('AC5 a node run of a script outside desk\'s installed code is refused', spawnRefusal(fromTree, fromTree.run(), code)?.includes('not a script in desk\'s installed code'), true);
  const rr = runHandler(fromTree, {}, { dir: join(dir, 'tree'), deskCode: code });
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
  t('AC7 a worker tree holding its own registry changes nothing: evil is unknown', out, j([[], 1]));
  t('AC7 desk\'s code is the folder the module is installed in', DESK_CODE, fileURLToPath(new URL('../desk', import.meta.url)));
}

// The pass's records for a host action park.
{
  const parked = { key: 'HA-8', state: 'parked', park: { question: 'host action fixture-echo {"text":"x"}', clears_when: { kind: 'host-action', handler: 'fixture-echo', params: { text: 'x' }, head: 'h8' } } };
  t('a host action park waits on the pass, not the person', waitingOnRead(parked), true);
  t('its condition reads as the handler finishing', describeCond(parked.park.clears_when), 'host action fixture-echo finished');
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
