// suite: key-scan (a key in a finished worker's transcript is one security ask naming the session and the key's prefix)
// layer: L1
// covers: desk/bin/pass/key-scan.mjs desk/bin/env-secrets.mjs
// DS-1144 AC6: the pass reads a finished worker's stream-json log once, and a key in it is one security
// ask naming the session, the ticket and each key's prefix only. Scratch state directory only.
import { writeFileSync, appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scanSession, transcriptKeys, keyScanPath } from '../desk/bin/pass/key-scan.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

// Fake keys, built so no key-shaped literal sits in this file.
const body = ['Q7', 'w2', 'E9', 'r4', 'T1', 'y6', 'U3', 'i8', 'O5', 'p0', 'A2', 's7'].join('');
const GATEWAY = `sk-${body}`;
const SLACK = `xoxb-${body}`;
const line = (o) => `${JSON.stringify(o)}\n`;
const assistant = (text) => line({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const toolResult = (text) => line({ type: 'user', message: { content: [{ type: 'tool_result', content: [{ type: 'text', text }] }] } });

const state = scratch('key-scan-');
const log = join(state, 'AA-60.log');
writeFileSync(log, [line({ type: 'system', subtype: 'init', session_id: '933cbb5a' }), assistant('Reading the env file.'),
  // An escape before the key, as JSON writes a newline, must not hide it.
  toolResult(`LOG_LEVEL=debug\nAI_GATEWAY_API_KEY=${GATEWAY}`), assistant(`Bearer ${GATEWAY} and ${SLACK}`)].join(''));

t('the prefixes a stream-json log holds, each once', transcriptKeys(readFileSync(log, 'utf8')), ['sk-', 'xoxb-']);

const asks = [];
const ask = (text) => asks.push(text);
const found = scanSession({ stateDir: state, key: 'AA-60', session: '933cbb5a', log, ask });
t('AC6 a key in a finished session is one security ask', asks.length, 1);
t('AC6 it names the session, its ticket and each key\'s prefix', ['933cbb5a', 'AA-60', '"sk-"', '"xoxb-"'].every((s) => asks[0].includes(s)), true);
t('AC6 and never more of the key than its prefix', [GATEWAY, SLACK, body, body.slice(0, 6)].some((s) => asks[0].includes(s)), false);
t('nor does the scan record keep more', readFileSync(keyScanPath(state), 'utf8').includes(body.slice(0, 6)), false);
t('the scan says what it asked', found?.prefixes, ['sk-', 'xoxb-']);

scanSession({ stateDir: state, key: 'AA-60', session: '933cbb5a', log, ask });
t('a later pass finding the same worker exited does not ask again', asks.length, 1);

appendFileSync(log, assistant('Carrying on with no keys.'));
scanSession({ stateDir: state, key: 'AA-60', session: '933cbb5a', log, ask });
t('a resumed session is read from where the last read stopped, so its old key is not asked twice', asks.length, 1);
appendFileSync(log, toolResult(`token ghp_${body}`));
scanSession({ stateDir: state, key: 'AA-60', session: '933cbb5a', log, ask });
t('a key its new lines hold is asked, naming only the new prefix', [asks.length, asks[1]?.includes('"ghp_"'), asks[1]?.includes('"sk-"')], [2, true, false]);

const clean = join(state, 'AA-61.log');
writeFileSync(clean, assistant('Read env-secrets.mjs: prefixes sk-, xoxb-, AKIA; a fixture sets sk_test_1 and hf_transfer.'));
t('a session with no key, prefixes named in prose included, asks nothing', [scanSession({ stateDir: state, key: 'AA-61', session: 'abc123', log: clean, ask }), asks.length], [null, 2]);
t('a session with no log is skipped, and read once it has one', scanSession({ stateDir: state, key: 'AA-62', session: 'nolog', log: join(state, 'none.log'), ask }), null);

const flaky = join(state, 'AA-63.log');
writeFileSync(flaky, assistant(`Bearer ${GATEWAY}`));
let threw = false;
try { scanSession({ stateDir: state, key: 'AA-63', session: 'flaky1', log: flaky, ask: () => { throw new Error('asks.json locked'); } }); } catch { threw = true; }
const retried = scanSession({ stateDir: state, key: 'AA-63', session: 'flaky1', log: flaky, ask });
t('an ask that throws leaves the log to be read again, so the next pass still asks', [threw, retried?.prefixes, asks.length], [true, ['sk-'], 3]);

console.log(`key-scan: ${fails ? `${fails} failed` : 'all passed'}`);
process.exit(fails ? 1 : 0);
