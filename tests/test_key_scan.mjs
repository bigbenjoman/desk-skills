// suite: key-scan (a key in a finished worker's transcript is one security ask naming the session and the key's prefix)
// layer: L2
// covers: desk/bin/pass/key-scan.mjs desk/bin/key-alerts.mjs desk/bin/env-secrets.mjs
// DS-1431: a PEM block with no key material in it (a committed CI placeholder) is no key, and a key read
// from a file committed in the repo at that content says so.
// DS-1144 AC6: the pass reads a finished worker's stream-json log once, and a key in it is one security
// ask naming the session, the ticket and each key's prefix only. Scratch state directory only.
import { writeFileSync, appendFileSync, existsSync, readFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { keyPrefixesIn, keyMaterialIn } from '../desk/bin/env-secrets.mjs';
import { rsaKey, ecKey, edKey, pemOf, opensshPem } from './lib/private_keys.mjs';
import { scratch } from './scratch.mjs';

// desk-env.mjs, which key-scan.mjs imports, reads its homes when it loads.
const home = scratch('key-alerts-');
Object.assign(process.env, { HOME: home, DESK_HOME: join(home, 'desk') });
const { scanSession, scanWorker, transcriptKeys, transcriptSources, callLabel, keyScanPath, keysOf, exposureLog, addExposure, fileRead } = await import('../desk/bin/pass/key-scan.mjs');

// Every commit here is from before the sessions scanned (BEGAN), unless a case says otherwise.
process.env.GIT_COMMITTER_DATE = process.env.GIT_AUTHOR_DATE = '2026-12-01T00:00:00Z';
const BEGAN = '2026-12-02T00:00:00.000Z', SINCE = '2026-12-02T01:00:00Z';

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
appendFileSync(log, toolResult(`token ghp_${body}${body}`));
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
{
  // scanWorker, as the pass calls it: the worker's log under its batch state, and a scan that throws only said.
  const own = scratch('key-scan-worker-');
  mkdirSync(join(own, 'logs'));
  writeFileSync(join(own, 'logs', 'AA-58.log'), assistant(`Bearer ${GATEWAY}`));
  const said = [];
  const say = (text) => said.push(text);
  const failed = scanWorker({ stateDir: own, key: 'AA-58', session: 'w1', ask: () => { throw new Error('asks.json locked'); }, say });
  t('scanWorker: an ask that throws is said, not thrown, and the log is left to be read again',
    [failed, said.length, said[0]?.startsWith('AA-58: its transcript\'s key scan did not finish (asks.json locked)')], [null, 1, true]);
  const workerAsks = [];
  const hit = scanWorker({ stateDir: own, key: 'AA-58', session: 'w1', ask: (text) => workerAsks.push(text), say });
  t('scanWorker: it reads <state>/logs/<key>.log, asks once and says the ask is on needs-you',
    [hit?.prefixes, workerAsks.length, said[1]?.startsWith('AA-58: ') && said[1]?.endsWith('; on needs-you')], [['sk-'], 1, true]);
  t('scanWorker: a worker with no log there says nothing', [scanWorker({ stateDir: own, key: 'AA-57', session: 'w2', ask, say }), said.length], [null, 2]);
}
{
  const rows = readFileSync(exposureLog(state), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  t('each ask is one exposure line with its time, ticket, session and prefixes, kept after a later read of the session',
    rows.map((r) => [r.key, r.session, r.prefixes, r.committed, Number.isFinite(Date.parse(r.at))]),
    [['AA-60', '933cbb5a', ['sk-', 'xoxb-'], false, true], ['AA-60', '933cbb5a', ['ghp_'], false, true], ['AA-63', 'flaky1', ['sk-'], false, true]]);
  const timed = join(state, 'AA-59.log');
  const stamp = (h, o) => line({ ...JSON.parse(o), timestamp: `2026-12-01T${h}:00:00.000Z` });
  writeFileSync(timed, stamp('08', assistant('Starting.')) + stamp('09', toolResult(GATEWAY)) + toolResult(GATEWAY) + stamp('10', assistant('No key here.')) + stamp('11', assistant(SLACK)));
  scanSession({ stateDir: state, key: 'AA-59', session: 'timed1', log: timed, ask: () => ({ id: 12 }) });
  const row = JSON.parse(readFileSync(exposureLog(state), 'utf8').trim().split('\n').at(-1));
  t('an exposure line keeps when each key showed, a line with no time taking the one before it, and its ask\'s id',
    [row.times, row.ask], [['2026-12-01T09:00:00.000Z', '2026-12-01T11:00:00.000Z'], 12]);
  t('nor does the exposure line keep more of a key than its prefix', readFileSync(exposureLog(state), 'utf8').includes(body.slice(0, 6)), false);
}

// Repo fixtures and grep patterns are not keys: only what follows a prefix counts, against that provider's minimum.
const falseAlerts = [
  "const WEBHOOKS = ['https://hooks.slack.com/', 'https://discord.com/api/webhooks/', 'https://discordapp.com/api/webhooks/'];",
  "envOf('sk_test_abc\\u0001')",
  "GH_TOKEN: 'ghs_INSTALLATION'",
  'https://hooks.slack.com/x',
  'sk-xxxx|github_pat_|xoxb-',
];
for (const text of falseAlerts) t(`no prefix in ${text}`, keyPrefixesIn(text), []);
const fixtures = join(state, 'AA-64.log');
writeFileSync(fixtures, falseAlerts.map((s, i) => (i % 2 ? assistant(s) : toolResult(s))).join(''));
t('a session reading those fixtures and patterns raises no security ask',
  [scanSession({ stateDir: state, key: 'AA-64', session: 'fixtures1', log: fixtures, ask }), asks.length], [null, 3]);

const b36 = `${body}${body}`.slice(0, 36);
const real = [
  ['ghp_', `ghp_${b36}`], ['gho_', `gho_${b36}`], ['ghu_', `ghu_${b36}`], ['ghs_', `ghs_${b36}`], ['ghr_', `ghr_${b36}`],
  ['sk_live_', `sk_live_${body}`], ['sk_test_', `sk_test_${body}`], ['rk_live_', `rk_live_${body}`], ['rk_test_', `rk_test_${body}`],
  ['https://hooks.slack.com/', `https://hooks.slack.com/services/T0123ABCD/B0123ABCD/${body}`],
  ['https://hooks.slack.com/', `https://hooks.slack.com/workflows/T0123ABCD/A0123ABCD/123456789012345678/${body}`],
  ['https://hooks.slack.com/', `https://hooks.slack.com/triggers/T0123ABCD/1234567890123/${body}`],
  ['https://hooks.slack.com/', `https://hooks.slack.com/actions/T0123ABCD/1234567890123/${body}`],
  ['https://hooks.slack.com/', `https://hooks.slack.com/actions/A0123ABCD/1234567890123/${body}`],
  ['https://hooks.slack.com/', `https://hooks.slack.com/app/T0123ABCD/1234567890123/${body}`],
  ['https://discord.com/api/webhooks/', `https://discord.com/api/webhooks/123456789012345678/${body}${body}${body}`],
  ['https://discordapp.com/api/webhooks/', `https://discordapp.com/api/webhooks/123456789012345678/${body}${body}${body}`],
  ['AKIA', `AKIA${body.toUpperCase().slice(0, 16)}`],
  // DS-1378 AC2 to AC4: OpenAI project, Anthropic and OpenRouter keys are still keys.
  ['sk-', `sk-proj-${body}`],
  ['sk-', `sk-ant-api03-${body}${body}-${body}_${body}AA`],
  ['sk-', `sk-or-v1-${'0123456789abcdef'.repeat(4)}`],
  ['SG.', `SG.${body.slice(0, 22)}.${body}${body}`],
  ['sk.', `sk.${body}.${body}`],
  ['pat', `pat${body.slice(0, 14)}.${'0123456789abcdef'.repeat(4)}`],
  ['dp.', `dp.st.prd.${body}`],
  // DS-1739: a Google API key's body is exactly 35 characters.
  ['AIza', `AIza${`${body}${body}`.slice(0, 33)}-_`],
  // Every other prefix the scanner knows, with a generated key's body after it.
  ...['whsec_', 'xoxb-', 'xoxp-', 'xoxa-', 'xoxe-', 'xapp-', 'ASIA', 'github_pat_', 'glpat-', 'npm_', 'hf_', 'shpat_',
    'shpss_', 'shpca_', 'shppa_', 'gsk_', 'lin_api_', 'sntrys_', 'sntryu_', 'sq0csp-', 'sq0atp-', 'xoxs-', 'xoxr-', 'secret_',
    'ntn_', 'r8_', 'figd_', 'glc_', 'glsa_', 'pypi-'].map((p) => [p, `${p}${body}`]),
];
for (const [prefix, key] of real) {
  t(`a real-shaped ${prefix} key still gives its prefix, alone and inside a |-joined line`,
    [keyPrefixesIn(key), keyPrefixesIn(`sk-xxxx|${key}|xoxb-`)], [[prefix], [prefix]]);
}
// DS-1378 AC1: a fixture of lower-case words of up to 12 letters or digits joined by hyphens, 24 or more
// characters long, is not a key.
const hyphenated = `sk-${['test', 'dummy', 'gateway', 'key', '0001'].join('-')}`;
t('DS-1378 AC1 an sk- fixture of short lower-case words joined by hyphens gives nothing, in a line too',
  [hyphenated.length - 3 >= 24, keyPrefixesIn(hyphenated), keyPrefixesIn(`const KEY = '${hyphenated}';`)], [true, [], []]);
t('the fixture ending a question or an exclamation gives nothing',
  [keyPrefixesIn(`is ${hyphenated}? yes`), keyPrefixesIn(`use ${hyphenated}!`)], [[], []]);
t('one with a part of 13 still gives sk-', keyPrefixesIn(`sk-test-dummy-${'a'.repeat(13)}-0001`), ['sk-']);
const hex = '0123456789abcdef';
t('an sk- body holding a lower-case UUID (sk-lf-<uuid>) still gives sk-',
  keyPrefixesIn(`sk-lf-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12)}-${hex.slice(0, 4)}-${hex.slice(4)}`), ['sk-']);
t('a ghs_ key of 35 characters after the prefix gives nothing; one of 36 gives ghs_',
  [keyPrefixesIn(`ghs_${b36.slice(0, 35)}`), keyPrefixesIn(`ghs_${b36}`)], [[], ['ghs_']]);

// DS-1739 AC1: a thinking block's signature (and a redacted one's data) is opaque base64 the API wrote, not
// text anyone printed, so an AIza in it is no key. The same string as the worker's text still is.
{
  const google = `AIza${b36.slice(0, 35)}`;
  const thinking = (block, extra = {}) => line({ type: 'assistant', ...extra, message: { content: [block] } });
  const signed = [
    thinking({ type: 'thinking', thinking: '', signature: `CAQS${body}+AIza${body.slice(0, 8)}+${body}==` }),
    thinking({ type: 'thinking', thinking: '', signature: google }, { parent_tool_use_id: 'toolu_7' }),
    thinking({ type: 'redacted_thinking', data: google }),
  ].join('');
  t('DS-1739 AC1 an AIza only inside thinking signatures and redacted data gives no key', [transcriptKeys(signed), transcriptSources(signed)], [[], []]);
  t('DS-1739 AC1 the thinking itself is still read', transcriptKeys(thinking({ type: 'thinking', thinking: `found ${google}`, signature: body })), ['AIza']);
  t('DS-1739 AC1 the same key as the worker\'s text is still a key', transcriptKeys(assistant(google)), ['AIza']);
  t('DS-1739 a sub-agent\'s text is named as a sub-agent\'s, not the worker\'s',
    transcriptSources(thinking({ type: 'text', text: google }, { parent_tool_use_id: 'toolu_7' })).map(({ prefixes, source }) => ({ prefixes, source })),
    [{ prefixes: ['AIza'], source: 'a sub-agent\'s own text' }]);
}

// DS-1375 AC3: the ask names the command that printed a key, not only the session, and holds no more
// of any key than its prefix, the command's own text included.
const WHSEC = `whsec_${body}`;
const toolUse = (id, name, input) => line({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
const resultOf = (id, text) => line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: text }] }, tool_use_result: { stdout: text } });
const printed = join(state, 'AA-65.log');
writeFileSync(printed, [
  toolUse('toolu_1', 'Bash', { command: 'git status --short' }), resultOf('toolu_1', 'M desk/bin/x.mjs'),
  toolUse('toolu_2', 'Bash', { command: 'node -e "require(\'dotenv\').config({ path: \'.env.local\' }); console.log(process.env)"' }),
  resultOf('toolu_2', `{ LOG_LEVEL: 'debug', CLERK_WEBHOOK_SECRET: '${WHSEC}' }`),
  toolUse('toolu_3', 'Bash', { command: `curl -H 'svix-signature: ${WHSEC}' localhost:3274` }), resultOf('toolu_3', 'ok'),
  toolUse('toolu_4', 'Read', { file_path: '/w/apps/web/test/fixture.json' }), resultOf('toolu_4', `{"secret": "${SLACK}"}`),
].join(''));
const at = scanSession({ stateDir: state, key: 'AA-65', session: 'cmd1', log: printed, ask });
t('AC3 the ask names the command whose output held the key, beside the session',
  [asks.length, asks[3]?.includes('cmd1'), asks[3]?.includes('the output of Bash `node -e …` ("whsec_")')], [4, true, true]);
t('AC3 a key in a command\'s own input names that command, its key not shown',
  asks[3]?.includes('Bash `curl -H …`, in its own input ("whsec_")'), true);
t('AC3 a file read names the file', asks[3]?.includes('the output of Read `/w/apps/web/test/fixture.json` ("xoxb-")'), true);
t('AC3 a call that printed no key is not named', asks[3]?.includes('git status'), false);
t('AC3 the ask still holds no more of any key than its prefix', [body, body.slice(0, 6)].some((s) => asks[3]?.includes(s)), false);
t('AC3 the scan returns each source', at?.sources?.map((s) => s.prefixes), [['whsec_'], ['whsec_'], ['xoxb-']]);
const later = join(state, 'AA-66.log');
writeFileSync(later, resultOf('toolu_9', `STRIPE_WEBHOOK_SECRET=${WHSEC}`));
t('a result whose call was in an earlier read is named by its id',
  transcriptSources(readFileSync(later, 'utf8')).map(({ prefixes, source }) => ({ prefixes, source })), [{ prefixes: ['whsec_'], source: 'the output of a tool call (toolu_9) from an earlier part of the log' }]);
t('a call whose input holds a private key shows none of it',
  callLabel('Bash', { command: 'printf "-----BEGIN RSA PRIVATE KEY-----\\nabc"' }), 'Bash `printf …`');
t('a long command is cut', callLabel('Bash', { command: `echo ${'ab '.repeat(80)}` }).length < 140, true);
// Only plain words are shown, so a credential no key prefix names stays out too.
const PW = ['Hu', 'nt', 'er', '22', 'xQ'].join('');
const unnamed = [
  ['an assignment of a key variable shows its name only', `AWS_SECRET_ACCESS_KEY=${PW}${body} aws s3 ls`, 'Bash `AWS_SECRET_ACCESS_KEY=… aws …`'],
  ['a database URL\'s password', `psql postgres://app:${PW}@db/x?k=${WHSEC}`, 'Bash `psql …`'],
  ['a bearer token', `curl -H "Authorization: Bearer eyJ${body}.${body}" localhost`, 'Bash `curl -H …`'],
  ['a padded base64 credential is never taken for a variable name', `curl -H "Authorization: Basic dXNlcj${body}==" localhost`, 'Bash `curl -H …`'],
  ['a padded base64 value at the start of a command', `B64${body}= base64 -d`, 'Bash `… -d`'],
  ['a lower-case password as its own argument', 'sshpass -p hunter ssh host && printenv', 'Bash `sshpass -p … && printenv`'],
  ['a webhook key with a / early in its body', `echo whsec_ab/${body}`, 'Bash `echo …`'],
  ['a short password with no prefix', `mysql -u root -p${PW}`, 'Bash `mysql -u …`'],
];
for (const [name, command, want] of unnamed) t(`callLabel: ${name}`, callLabel('Bash', { command }), want);
t('a file path keeps its short parts and hides a long one', callLabel('Read', { file_path: `/Users/me/DS-1375/${PW}${body}/.env` }), 'Read `/Users/me/DS-1375/…/.env`');
const leaky = join(state, 'AA-67.log');
writeFileSync(leaky, toolUse('toolu_7', 'Bash', { command: `API_SECRET=${PW} node -e "console.log(process.env)"` }) + resultOf('toolu_7', `X=${WHSEC}`));
scanSession({ stateDir: state, key: 'AA-67', session: 'cmd2', log: leaky, ask });
t('the ask holds no credential from the command that printed a key', [asks.at(-1)?.includes('API_SECRET=…'), asks.at(-1)?.includes(PW)], [true, false]);

// DS-1955: Google Drive's crash reporter carries two of Google's own client keys in its command line, so a
// process list prints them. Those are passed over there and nowhere else, and an ask names where a key sat.
{
  const own = scratch('key-scan-crashpad-');
  mkdirSync(join(own, 'logs'));
  const [feedback, survey, other] = [b36, [...b36].reverse().join(''), `${b36.slice(9)}${b36}`].map((b) => `AIza${b.slice(0, 35)}`);
  const HANDLER = '/Applications/Google Drive.app/Contents/MacOS/crashpad_handler';
  const flags = (a, b) => `--database=/Users/me/Library/Crashpad --annotation=anonymous_feedback_submit_api_key=${a} --annotation=prod=Drive --annotation=survey_api_key=${b} --handshake-fd=5`;
  const handler = `ben   812   0.0  0.1 34150000  9000   ??  S    Mon09AM   0:00.05 ${HANDLER} ${flags(feedback, survey)}`;
  const HEADER = 'USER  PID  %CPU %MEM  VSZ  RSS  TT  STAT STARTED  TIME COMMAND';
  let n = 0;
  const scan = (...calls) => {
    const key = `CC-${++n}`, asked = [], said = [];
    writeFileSync(join(own, 'logs', `${key}.log`), calls.map(([command, text], i) => toolUse(`c${i}`, 'Bash', { command }) + resultOf(`c${i}`, text)).join(''));
    scanWorker({ stateDir: own, key, session: key, ask: (text) => asked.push(text), say: (text) => said.push(text) });
    return { asked, said };
  };
  const only = scan(['ps aux', [HEADER, handler, 'ben 900 0.0 0.1 1 1 ?? S 9:01AM 0:01.00 /usr/bin/ssh-agent -l'].join('\n')]);
  t('DS-1955 AC1 the crash reporter\'s two keys in a ps listing raise no ask, and one line says what was passed over',
    [only.asked, only.said], [[], ['CC-1: the key scan passed over Google\'s own client keys in the command line of crashpad_handler (anonymous_feedback_submit_api_key, survey_api_key)']]);
  t('DS-1955 AC1 nor is there an exposure line', existsSync(exposureLog(own)), false);
  t('DS-1955 AC1 a listing printed inside JSON, its newlines written, is passed over too',
    scan(['cat worker.log', JSON.stringify({ out: `${handler}\n${handler}` })]).asked, []);
  const from = (command, text) => { const { asked } = scan([command, text]); return [asked.length, /\("AIza"(.*?)\)[.;]/.exec(asked[0])?.[1], [feedback, survey, other].some((k) => asked[0]?.includes(k.slice(4, 12)))]; };
  const node = `ben   901   0.0  0.1 34150000  9000 s001  S+   9:01AM   0:01.00 /usr/local/bin/node server.js --key=${feedback}`;
  t('DS-1955 AC2 AC3 the same key in another program\'s command line, beside the crash reporter\'s or not, is asked, naming that program',
    [from('ps aux', `${HEADER}\n${handler}\n${node}`), from('ps aux', `ben 902 0.0 0.1 1 1 ?? Ss 22Dec26 0:01.00 node x.js --key=${feedback}`), from('ps -axo pid,command', `901 node --key=${feedback}`), from('ps -axo command | cat', `/usr/local/bin/node x.js --key=${feedback}`)],
    Array(4).fill([1, ', in the command line of node', false]));
  t('DS-1955 AC2 AC3 a key in another annotation of the crash reporter is asked, as is one in another program\'s annotation of that name',
    [from('ps aux', handler.replace('--annotation=prod=Drive', `--annotation=maps_api_key=${other}`)), from('ps aux', handler.replace('MacOS/crashpad_handler', 'MacOS/Google Drive'))],
    [[1, ', in the command line of crashpad_handler', false], [1, ', in the command line of Google Drive', false]]);
  t('DS-1955 AC2 a key under those names on a line of its own after the crash reporter\'s is asked, its newline real or written',
    [`${handler}\n --annotation=survey_api_key=${other}`, JSON.stringify(`${handler}\n --annotation=survey_api_key=${other}`)].map((text) => scan(['ps aux', text]).asked.length), [1, 1]);
  t('DS-1955 AC2 another kind of key in the crash reporter\'s own annotation is asked',
    scan(['ps aux', handler.replace(survey, GATEWAY)]).asked.map((a) => a.includes('starting "sk-"')), [true]);
  t('DS-1955 AC3 a key in a file is asked naming the file: a grep\'s line, a diff\'s, and a plain read',
    [from('grep -rn KEY .', `./app/.env.example:3:KEY=${other}`), from('grep -r KEY .', `./app/.env.example:KEY=${other}`),
      from('git diff', `--- a/app/maps.js\n+++ b/app/maps.js\n@@ -1 +1 @@\n+const KEY = '${other}';`), from('cat /w/app/maps.js', `KEY=${other}`)],
    [[1, ', in the file ./app/.env.example', false], [1, ', in the file ./app/.env.example', false], [1, ', in the file app/maps.js', false], [1, ', in the file /w/app/maps.js', false]]);
  t('DS-1955 AC3 where the output shows no program or file, the ask names the command alone, and no word beside the key',
    [from('printenv', `KEY=${other}`), from('ps aux; cat x', `hunter ${other}`), from('ps aux', `ben 901 0.0 0.1 1 1 ?? S 9:01AM 0:01.00 ${other}`)], Array(3).fill([1, '', false]));
  t('DS-1955 AC2 a command after the crash reporter\'s on one line keeps its key',
    scan(['cat run.sh', `/x/crashpad_handler --database=/x; /usr/bin/node --annotation=survey_api_key=${other}`]).asked.length, 1);
  const PYTHON = '/opt/homebrew/Python.app/Contents/MacOS/Python';
  t('DS-1955 AC3 a program\'s arguments are never shown, an app bundle\'s included',
    [from('ps aux', `ben 901 0.0 0.1 1 1 ?? S 9:01AM 0:01.00 ${PYTHON} deploy.py hunter2pw --key=${other}`), from('ps aux', `ben 901 0.0 0.1 1 1 ?? S 9:01AM 0:01.00 /usr/bin/python3 deploy.py hunter2pw --key=${other}`)],
    [[1, ', in the command line of Python', false], [1, ', in the command line of python3', false]]);
  const NODE = `/usr/local/bin/node s.js --key=${other}`;
  t('DS-1955 AC3 a user is never named as the program, wherever ps -o puts it, and a program given a path is',
    [from('ps -axo pid,user,command', `901 ben ${NODE}`), from('ps -axo user,pid,command', `ben 901 ${NODE}`), from('ps aux | grep -o node.*', `ben 901 0.0 0.1 1 1 ?? S 9:01AM 0:01.00 ${NODE}`), from('/bin/ps -axo pid= -o command=', `901 node /srv/s.js --key=${other}`),
      from('ps -axo command', `node s.js --key=${other}`), from('ps -axo lstart,command', `Fri Dec 25 10:10:36 2026 ${NODE}`)], Array(6).fill([1, ', in the command line of node', false]));
  t('DS-1955 AC3 a macOS helper app and a program under Application Support are named',
    ['/Applications/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer)', '/Library/Application Support/Acme/agentd'].map((p) => from('ps -axo pid,command', `901 ${p} --key=${other}`)[1]),
    [', in the command line of Google Chrome Helper (Renderer)', ', in the command line of agentd']);
  t('DS-1955 AC3 the one file a command prints is named where its output does not say',
    ['cd /w && cat .env', 'cat /w/.env | head -5', "grep -n 'KEY|TOKEN$' /w/.env 2>/dev/null", '/usr/bin/grep -r KEY /w', 'cat /w/a /w/b', 'cat /w/.env; printenv'].map((c) => from(c, `3:KEY=${other}`)[1]),
    [', in the file /w/.env', ', in the file /w/.env', ', in the file /w/.env', '', '', '']);
  t('DS-1955 AC3 a file git show prints is named, and one whose name is words with capitals',
    [from('git show HEAD:app/GoogleService-Info.plist', `<string>${other}</string>`)[1], from('grep KEY app.log', `2026-12-25T10:00:00Z KEY=${other}`)[1]], [', in the file app/GoogleService-Info.plist', ', in the file app.log']);
  const PWD = 'hunter2pw', WORD = 'hunterpw';
  const named = (cwd, command, text) => transcriptSources(line({ type: 'system', cwd }) + toolUse('n1', 'Bash', { command }) + resultOf('n1', text)).flatMap((s) => s.from ?? []);
  t('DS-1955 AC3 a search\'s pattern is never shown as a file, whatever its flags',
    [`rg -C 3 ${PWD}`, `rg -t js ${PWD}`, `rg -I -g '*.env' ${PWD}`, `rg -e KEY -e ${PWD}`, `rg --glob x ${PWD}`, `grep -f x ${PWD}`, `rg ${PWD}`, `rg -C 3 KEY ${PWD}`].map((c) => named('/w', c, `  KEY=${other}`)), Array(8).fill([]));
  t('DS-1955 AC3 a word left first by a filter, or by another command, is never shown as the program',
    [`ps -axo command | grep -oE '[^ ]+ --key=.*'`, 'ps -axo pid,command | cut -d/ -f3', 'ps -axo command | tail -c 90', `ps -axo command; cat x`].map((c) => named('/w', c, `12 ${WORD} --key=${other}\n${WORD} --key=${other}`)), Array(4).fill([]));
  t('DS-1955 AC3 a user after a start time, or in ps fields given no dash, is not the program',
    [named('/w', 'ps -axo pid,lstart,user,command | grep -v grep', `901 Fri Dec 25 10:10:36 2026 ben ${NODE}`), named('/w', 'ps axo pid,user,command', `901 ben ${NODE}`), named('/w', 'ps -axo pid,command', `901 python3.11 s.py --key=${other}`)],
    [['in the command line of node'], ['in the command line of node'], ['in the command line of python3.11']]);
  t('DS-1955 AC3 a directory searched is not the file, and a line beside a match names its own',
    [named('/w', 'rg -n -C2 KEY src', `src/app.ts-12-KEY=${other}`), named('/w', 'rg --no-filename KEY src', `KEY=${other}`), named('/w', 'rg KEY src', `KEY=${other}`), named('/w', 'grep -rn -C2 KEY .', `./a/b.js-4-KEY=${other}`),
      named('/w', 'git grep KEY HEAD', `HEAD:src/app.ts:KEY=${other}`), named('/w', 'git grep -n KEY HEAD', `HEAD:src/app.ts:12:KEY=${other}`), named('/w', 'rg KEY', `config/app.yml:  key: ${other}`)],
    [['in the file src/app.ts'], [], [], ['in the file ./a/b.js'], ['in the file src/app.ts'], ['in the file src/app.ts'], ['in the file config/app.yml']]);
  t('DS-1955 AC3 one file printed by a search with a count, a quoted escape, jq, awk or cut is named',
    ['grep -n -A 3 KEY .env', 'grep -n "KEY\\|TOKEN" .env', 'jq . .env', "awk '/KEY/' .env", 'cut -d= -f2 .env', '/usr/bin/grep KEY .env', 'rg KEY .env'].map((c) => named('/w', c, `KEY=${other}`)), Array(7).fill(['in the file .env']));
  t('DS-1955 AC3 a pattern with a quoted part joined on, or an escaped quote, is one word and never shown as the file',
    [`rg -n PASS="${PWD}" | cut -d: -f2-`, `rg -n "PASS=\\"hunter.pw" | cut -d: -f2-`, `rg -n "PASS="${PWD}`, `grep -rn 'PASS='"hunter.pw"`, `rg "-tjs" hunter.pw`, `cat x | grep KEY"${PWD}"`, `sed "s/KEY="${PWD}`, `rg KEY #hunter.pw`]
      .map((c) => named('/w', c, `12:KEY=${other}`)), Array(8).fill([]).with(5, ['in the file x']));
  t('DS-1955 AC3 a quoted part joined to a flag, a pattern or a path leaves the one file named',
    [`cut -d'=' -f2 .env`, `grep -n KEY="x" .env`, `grep KEY "a"/.env`, `cat a/".env"`].map((c) => named('/w', c, `KEY=${other}`)),
    [['in the file .env'], ['in the file .env'], ['in the file a/.env'], ['in the file a/.env']]);
  t('DS-1955 AC3 a search\'s line is named by its file whatever the file is called',
    [['grep -r KEY .', './app/Dockerfile:ENV KEY='], ['rg KEY', 'config/.env.production:KEY='], ['rg KEY', 'Dockerfile:ENV KEY='], ['rg -n KEY config', 'config/.env.production:3:KEY='], ['cd app && rg KEY . | head -5', './Dockerfile:KEY='],
      ['grep KEY app/Dockerfile .env', 'app/Dockerfile:KEY='], ['rg -g "*.env*" KEY; true', 'config/.env.production:KEY='], ['grep -H KEY config/*', 'config/.env.production:KEY='], ['grep KEY config/*', 'config/.env.production:KEY='],
      ['git grep KEY HEAD', 'HEAD:config/.env.production:KEY='], ['git grep -n KEY HEAD:config', 'HEAD:config/.env.production:3:KEY='], ['git grep KEY Dockerfile', 'Dockerfile:ENV KEY='], ['git -C /w grep KEY', 'app/Dockerfile:KEY=']].map(([c, l]) => named('/w', c, `${l}${other}`)),
    ['./app/Dockerfile', 'config/.env.production', 'Dockerfile', 'config/.env.production', './Dockerfile', 'app/Dockerfile', 'config/.env.production', 'config/.env.production', 'config/.env.production',
      'config/.env.production', 'config/.env.production', 'Dockerfile', 'app/Dockerfile'].map((f) => [`in the file ${f}`]));
  t('DS-1955 AC3 a line of context is named by its file too, by its line number',
    [['rg -n -C2 KEY app', `app/Dockerfile-12-KEY=${other}`], ['git grep -n -A2 KEY HEAD', `HEAD:config/.env.production-4-KEY=${other}`],
      ['rg -n -C1 URL', `app/Dockerfile:3:URL\napp/Dockerfile-dev:8:URL\napp/Dockerfile-dev-9-KEY: ${other}`], ['rg -n -C1 URL | head', `logs/2026-12-25/app-4-KEY=${other}`]].map(([c, text]) => named('/w', c, text)),
    [['in the file app/Dockerfile'], ['in the file config/.env.production'], ['in the file app/Dockerfile-dev'], []]);
  t('DS-1955 AC3 a word of the line is not shown as its file where the search may name none',
    [['grep -rh KEY .', ''], ['rg -I KEY', ''], ['rg KEY app/x', ''], ['cat a b | grep KEY', ''], ['printenv; rg KEY', ''], ['rg KEY | grep -v x y', ''], ['rg KEY | cut -d: -f2-', ''], ['rg -r x KEY', ''], ['grep KEY *', ''], ['git grep KEY f', 'f:'],
      ['rg -C1 URL | grep KEY', 'app/x-'], ['rg -C1 URL', 'app/x:URL\napp/x-']].map(([c, before]) => named('/w', c, `${before}${WORD}:${other}`)), Array(12).fill([]));
  t('DS-1955 AC3 with two searches in one command, a word of the file one of them searched is not shown as the file',
    [['git grep hunter; grep hunter .env', ''], ['grep AIza creds.txt || grep -rn AIza .', ''], ['grep AIza creds.txt || grep -r AIza .', ''], ['rg sk- .credentials; rg sk-', ''], ['rg KEY; git grep KEY main -- src', 'main:'],
      ['rg -C1 URL; rg KEY', 'app/x:URL\napp/x-'], ['rg -n -C1 URL; rg KEY', 'k.yml-4-']].map(([c, before]) => named('/w', c, `${before}${WORD}:${other}`)), Array(7).fill([]));
  t('DS-1955 AC3 two searches that both show the file name it, in one directory or two',
    [['git grep KEY; rg KEY', 'app/x.js:'], ['grep -r KEY src; grep -r KEY lib', 'lib/Dockerfile:'], ['grep KEY .env; grep -rn KEY src', 'src/app.ts:3:']].map(([c, before]) => named('/w', c, `${before}KEY=${other}`)),
    [['in the file app/x.js'], ['in the file lib/Dockerfile'], ['in the file src/app.ts']]);
  t('DS-1955 AC3 a glob that may match one file names only a path that opens as the glob does',
    [['grep hunter ./*.txt', ''], ['grep hunter /w/*.txt', ''], ['rg hunter ./c*', './'], ['grep hunter ./*.txt', './a.txt:'], ['grep hunter /w/*.txt', '/w/a.txt:'], ['grep hunter *.txt .env', 'a.txt:']].map(([c, before]) => named('/w', c, `${before}${WORD}:${other}`)),
    [[], [], [], ['in the file ./a.txt'], ['in the file /w/a.txt'], ['in the file a.txt']]);
  t('DS-1955 AC3 a line beside a match never has a word of it joined to its file\'s name',
    [['grep -r -A1 URL .', './config/app.yml:URL: x\n./config/app.yml-'], ['rg -C2 URL | tail -3', 'config/app.yml-'], ['rg -C2 URL', 'config/app.yml-'], ['rg -A2 URL | grep -v x', `x.yml-${WORD}:a\nx.yml-`], ['rg -n -C2 "$X" src', 'src/k.yml-4-'],
      ['rg -C2 "$X" src', 'src/k.yml-'], ['cat a b | grep KEY', 'hunter.pw:'], ['cat a b | grep KEY', 'db.host:5432:'], ['bash -c "rg KEY"', './']].map(([c, before]) => named('/w', c, `${before}${WORD}:${other}`)), Array(9).fill([]));
  t('DS-1955 AC3 a numbered line beside a match, in YAML or in a folder with a dash, is named, and so is a match with no number',
    [['rg -n -A2 maps config', `config/app.yml:3:maps:\nconfig/app.yml-4-  key: ${other}`], ['rg -n -C2 maps my-app', `my-app/app.yml-4-  key: ${other}`], ['rg -n -C2 maps', `k.yml:3:maps:\nk.yml-4-a-5-key: ${other}`],
      ['rg -C2 maps', `src/app.yml:key: ${other}`], ['rg -n -C2 maps | head -1', `src/app.yml-4-  # 2026-12-25 key: ${other}`]].map(([c, text]) => named('/w', c, text)),
    ['config/app.yml', 'my-app/app.yml', 'k.yml', 'src/app.yml', 'src/app.yml'].map((f) => [`in the file ${f}`]));
  t('DS-1955 AC3 a line beside a match with no line number names no file, whatever the match before it shows',
    [['git grep -A2 maps config/app.yml', `config/app.yml:maps: x\nconfig/app.yml-  my ${WORD}: `], ['git grep -A2 maps config/app.yml', `config/app.yml:maps: x\nconfig/app.yml-${WORD}:`], ['git grep -A2 maps feature/foo', `feature/foo:a.ts:maps\nfeature/foo:a.ts-  my ${WORD}: `],
      ['git grep -A2 maps feature/foo', 'feature/foo:a.ts:maps\nfeature/foo:a.ts-  KEY='], ['git grep -A2 maps main', `main:maps: x\nmain-  my ${WORD}: `], ['rg -A2 maps config', 'config/app.yml:maps:\nconfig/app.yml-  key: '], ['rg -C2 maps | head -3', 'my:maps\nmy-app.yml-  key: ']].map(([c, before]) => named('/w', c, `${before}${other}`)), Array(7).fill([]));
  t('DS-1955 AC3 a word of git grep that may be a commit or a file never has the text after it shown as a file',
    [['git grep KEY main', `main:${WORD}:`], ['git grep KEY feature/foo', `feature/foo:12:${WORD}:`], ['git grep KEY main --', 'main:src/a.ts:KEY='], ['git grep -n KEY feature/foo', 'feature/foo:src/a.ts:3:KEY='], ['git grep -n KEY src/a.ts', 'src/a.ts:3:KEY=']].map(([c, before]) => named('/w', c, `${before}${other}`)),
    [[], [], ['in the file src/a.ts'], ['in the file src/a.ts'], ['in the file src/a.ts']]);
  t('DS-1955 AC3 a number after the name proves it, wherever the path came from: a home folder, a glob, a line cut short',
    [['grep -rn KEY ~/.config', '/Users/me/.config/app/x.json:3:KEY='], ['grep -r KEY ~/.config', '/Users/me/.config/app/Dockerfile:KEY='], ['grep -n KEY .env*', '.env.local:3:KEY='], ['grep -n KEY 2026*', '2026-12-25.log:3:KEY='], ['grep -rn KEY . | cut -c1-200', './Dockerfile:3:ENV KEY='], ['rg -n KEY | cut -c 1-200 | head -5', 'Dockerfile:3:ENV KEY='],
      ['grep -r KEY . | cut -c-200', './Dockerfile:ENV KEY=']].map(([c, before]) => named('/w', c, `${before}${other}`)),
    ['/Users/me/.config/app/x.json', '/Users/me/.config/app/Dockerfile', '.env.local', '2026-12-25.log', './Dockerfile', 'Dockerfile', './Dockerfile'].map((f) => [`in the file ${f}`]));
  t('DS-1955 AC3 a glob, a home folder or a cut line with nothing to prove the name shows none',
    [['grep KEY .env*', `${WORD}:`], ['grep KEY *', `${WORD}:`], ['grep -r KEY ~/.config', `${WORD}:`], ['grep -n KEY .env*', `3:${WORD}:`], ['grep -n KEY .env*', `3:12:${WORD}:`], ['grep -n -C2 KEY .env*', `3-my ${WORD}-4-x: `], ['grep hunter .env; rg -n KEY src', `${WORD}:3:`],
      ['rg -n KEY | cut -c5-200', `${WORD}:`], ['rg -n KEY | cut -c1-200 x', `${WORD}:`], ['rg -n -C2 KEY | cut -c1-60', 'a-12-bc\na-12-b/x.ts:4:']].map(([c, before]) => named('/w', c, `${before}${other}`)), Array(10).fill([]));
  t('DS-1955 AC3 a file read from the home folder is named as it was typed',
    ['cat ~/.env', 'cd ~/app && cat .env', 'grep KEY ~/.env'].map((c) => named('/w', c, `KEY=${other}`)), [['in the file ~/.env'], ['in the file ~/app/.env'], ['in the file ~/.env']]);
  t('DS-1955 AC2 a filter that no search feeds never stops the scan, so a key another command printed is still asked',
    ['true | tail -1', 'true | sort', 'true | grep foo', 'true; true | rg foo'].map((c) => { const { asked, said } = scan([c, ''], ['printenv', `KEY=${other}`]); return [asked.length, said.some((s) => s.includes('did not finish'))]; }), Array(4).fill([1, false]));
  {
    const programs = ['', 'true', 'cd', 'cd app', 'cat', 'cat x', 'rg', 'rg KEY', 'rg --heading -n KEY', 'grep -r', 'grep -A', 'git', 'git grep', 'git -C', 'head -1', 'tail -1', 'sort', 'constructor', '-n', '"', "a\\ b"];
    const joins = ['|', ';', '&&', '||', '&', '|&'];
    const threw = programs.flatMap((a) => joins.flatMap((j) => programs.flatMap((b) => [`${a} ${j} ${b}`, `${a} ${j} ${b} | tail -1`])))
      .filter((c) => { try { return !named('/w', c, `x y:3:KEY=${other}\n\n3:KEY=${other}`); } catch { return true; } });
    t('DS-1955 AC2 no command of programs, filters and operators in any order makes the scan throw', threw, []);
  }
  t('DS-1955 AC3 a file or folder with a space in its name is named by a search',
    [['rg -n KEY', 'my docs/app.yml:3:KEY='], ['rg KEY', 'my docs/app.yml:KEY='], ['grep -rn KEY .', './my docs/app.yml:3:KEY='], ['rg KEY "my docs"', 'my docs/app.yml:KEY='], ['rg KEY my\\ docs', 'my docs/app.yml:KEY='], ['git grep KEY HEAD', 'HEAD:my docs/app.yml:KEY='],
      ['rg -n KEY /w/*', '/w/my docs/app.yml:3:KEY='], ['rg -n -C2 KEY', 'my docs/app.yml-3-KEY: '], ['rg KEY | head -5', 'my docs/app.yml:KEY=']].map(([c, before]) => named('/w', c, `${before}${other}`)),
    ['my docs/app.yml', 'my docs/app.yml', './my docs/app.yml', 'my docs/app.yml', 'my docs/app.yml', 'my docs/app.yml', '/w/my docs/app.yml', 'my docs/app.yml', 'my docs/app.yml'].map((f) => [`in the file ${f}`]));
  t('DS-1955 AC3 a few words of a file before a colon are not shown as its name',
    [['rg KEY app/x', `my ${WORD}:`], ['grep KEY /w/*', `/w/deploy --pw ${WORD}:`], ['grep KEY run.sh; rg KEY src', `src/deploy --pw ${WORD}:`], ['rg -C2 maps', `app.yml-  my ${WORD}:`], ['rg -n -C2 maps app/x', `3-my ${WORD}-4-x: `], ['rg -n -C2 maps /w/*', `3-my ${WORD}-4-x: `],
      ['rg -C2 maps', `my:maps\nmy-new ${WORD}.yml:`], ['rg -n -C2 maps', `app.yml-4-my ${WORD}-5-`], ['cat a b | grep KEY', `my ${WORD}:`]].map(([c, before]) => named('/w', c, `${before}${other}`)), Array(9).fill([]).with(4, ['in the file app/x']));
  t('DS-1955 AC3 a file whose name a search prints on a line above its matches is named',
    [['rg -n --heading KEY src', `src/a.ts\n3:KEY=${other}`], ['rg -n --heading KEY src', `src/a.ts\n3:KEY=x\n\nsrc/my docs/b.ts\n1:KEY=x\n4:KEY=${other}`], ['rg -n --heading -C1 KEY | head', `a.ts\n3:KEY=x\n--\n8-KEY=${other}`],
      ['rg -n --heading KEY | tail -3', `3:x\n\nb.ts\n1:KEY=${other}`], ['git grep -n --heading KEY HEAD', `HEAD:a.ts\n3:KEY=x\nHEAD:src/b.ts\n1:KEY=${other}`], ['git grep -n --heading --break KEY', `2026-12-25/b.ts\n1:KEY=${other}`], ['rg -n --heading KEY .env', `3:KEY=${other}`],
      ['rg --heading --no-heading KEY', `src/a.ts:KEY=${other}`]].map(([c, text]) => named('/w', c, text)),
    ['src/a.ts', 'src/my docs/b.ts', 'a.ts', 'b.ts', 'src/b.ts', '2026-12-25/b.ts', '.env', 'src/a.ts'].map((f) => [`in the file ${f}`]));
  t('DS-1955 AC3 the name above numbered matches is read past the lines a failed command opens with',
    named('/w', 'rg -n --heading KEY src missing', `Exit code 2\nrg: missing: No such file or directory (os error 2)\nsrc/a.ts\n3:KEY=${other}`), ['in the file src/a.ts']);
  t('DS-1955 AC3 a line above a match that may not be its file\'s name is not shown',
    [['rg --heading -C1 KEY', `a.ts\nx\n\n${WORD}\nKEY=${other}`], ['rg --heading KEY | tail -2', `${WORD}\nKEY=${other}`], ['rg --heading KEY app/x', `${WORD}\nKEY=${other}`], ['git grep --heading KEY', `a.ts\nx\n${WORD}\nKEY=${other}`], ['rg -n --heading KEY | sort', `${WORD}\n3:KEY=${other}`],
      ['rg -n --heading KEY | tail -1', `3:KEY=${other}`], ['rg -n --heading -C1 KEY', `a.ts\n3:KEY=x\n\n2026-12-25/b.ts\n3:KEY=${other}`], ['rg -n --heading KEY src; rg -n --heading KEY lib', `src/a.ts\n3:x\nlib/b.ts\n1:KEY=${other}`], ['cat a; rg -n --heading KEY', `${WORD}\n3:KEY=${other}`], ['grep -n --heading KEY a b', `${WORD}\n3:KEY=${other}`],
      ['rg -n --heading KEY', other], ['rg --heading KEY src missing', `Exit code 2\nrg: missing: No such file or directory (os error 2)\nsrc/a.ts\nKEY=${other}`], ['rg --heading KEY src', `src/a.ts\nKEY=${other}`],
      ['rg -n --heading KEY src missing', `Exit code 2\n3:KEY=${other}`], ['rg -n --heading KEY src missing', `src/a.ts\n3:KEY=x\nrg: missing: No such file or directory (os error 2)\n5:KEY=${other}`], ['rg -n --heading KEY', `... [12 lines truncated] ...\n5:KEY=${other}`]].map(([c, text]) => named('/w', c, text)), Array(16).fill([]));
  t('DS-1955 AC3 a folder searched is never shown as the file, whatever its name, where its line names no file for certain (F17)',
    [['rg -A2 token .github', '.github/workflows/ci.yml:token:\n.github/workflows/ci.yml-  value: '], ['rg -C2 token ~/.config', '/Users/me/.config/a.yml-  value: '], ['rg -C2 token .github', '.github/workflows/ci-main.yml:token: '],
      ['rg -C2 token ./conf.d/', './conf.d/a-b.yml:token: '], ['rg KEY .github | cut -d: -f2-', 'KEY='], ['rg -n KEY src | cut -d: -f2-', '3:KEY='], ['rg KEY .github | sed s/x/y/', '.github/a:KEY='], ['rg KEY .github | grep -n KEY', '1:.github/a-b:KEY=']]
      .map(([c, before]) => named('/w', c, `${before}${other}`)), Array(8).fill([]));
  t('DS-1955 AC3 the one file searched is named with lines beside a match, and past a last command that prints no key',
    ['rg -C2 KEY .env', 'rg KEY .env || true', 'grep KEY .env || echo "none"', 'cat .env; true', 'rg KEY .env | head -5; echo done'].map((c) => named('/w', c, `KEY=${other}`)), Array(5).fill(['in the file .env']));
  t('DS-1955 AC3 a path is named as typed, from a cd in its own command alone, since an earlier call\'s cd may still hold (F18)',
    [['cat .env', ''], ['grep KEY .env', ''], ['rg KEY .env', ''], ['cat ../.env', ''], ['cd app && cat .env', ''], ['cd /w/app && cat ../.env', ''], ['cd - && cat .env', '']]
      .map(([c]) => transcriptSources(line({ type: 'system', cwd: '/w' }) + toolUse('d1', 'Bash', { command: 'cd packages/app && pnpm test' }) + resultOf('d1', 'ok') + toolUse('d2', 'Bash', { command: c }) + resultOf('d2', `KEY=${other}`)).flatMap((s) => s.from ?? [])),
    [['in the file .env'], ['in the file .env'], ['in the file .env'], ['in the file ../.env'], ['in the file app/.env'], ['in the file /w/app/../.env'], []]);
  const DIFF = '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,3 @@\n import x;\n+const y = 1;\n x();';
  const HUNK = '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-x\n+KEY=', PATHED = HUNK.replace('+KEY', '+src/k.ts:3:KEY');
  const PS = 'ben 901 0.0 0.1 1 1 ?? S 9:01AM 0:01.00 /usr/local/bin/node s.js --key=';
  t('DS-1955 AC3 a process list or a search result is still named where the command only speaks of a diff',
    [['ps aux | grep "git diff"', PS], ['ps aux > /tmp/p; cat /tmp/p', PS], ['rg -n KEY src > /tmp/o; cat /tmp/o', 'src/k.ts:3:KEY=']].map(([c, before]) => named('/w', c, `${before}${other}`)),
    [['in the command line of node'], ['in the command line of node'], ['in the file src/k.ts']]);
  const each = (cases) => cases.map(([c, before]) => [c, ...named('/w', c, `${before}${other}`)]);
  // `from`'s first is how many items the scan raised.
  const callAlone = (cases) => [each(cases), cases.map(([c, before]) => from(c, `${before}${other}`).slice(0, 2))];
  const alone = (cases) => [cases.map(([c]) => [c]), cases.map(() => [1, ''])];
  const notOne = [...['git status\ngit diff', 'git diff; cat x', 'git diff && pnpm test | grep key', 'git diff || true', 'git diff; true', 'cd app && git diff', '(cd app && git diff)', 'git add -A && git diff --cached', 'git diff | head -40', 'git show |\n  cat', 'GIT_PAGER=cat git diff', 'timeout 9 git diff',
    'for b in x y; do git diff $b; done', 'git diff $BASE', 'git diff > /tmp/d; cat /tmp/d', 'git diff --stat | tail -3; git diff', 'bash x.sh', 'diff -u src/a.ts src/b.ts', 'git diff --no-index a b', 'git diff --src-prefix=x/', 'git log --format=%B', 'git stash show -p', 'gh pr view 3', 'git show -q HEAD:a.patch HEAD:b.patch'].map((c) => [c, HUNK]),
  ...['git diff | head -40', 'git diff; git status', 'bash x.sh'].flatMap((c) => [[c, PATHED], [c, HUNK.replace('+KEY=', `+${PS}`)], [c, HUNK.replace('-x\n+KEY=', ` ${PS}`)]]),
  ['git diff | cut -c2-', PATHED.replace(/^./gm, '')], ["git diff | sed 's/^+//' | grep KEY", 'src/k.ts:3:KEY='], ...['git -C /w log --oneline -p | grep key', 'git log --oneline \\\n  -p | grep key', 'git log --unified=5 | grep key', 'git --git-dir=.git diff | grep key', 'gh pr -R o/r diff 3 | grep key', "bash -c 'git diff | grep key'", 'x="$(git diff | grep key)"; echo "$x"', "# what's new\ngit diff | grep 'key'"].map((c) => [c, ` ${PS}`]),['bash x.sh | grep key', `+${PS}`], ['git diff /tmp/a.env /tmp/b.env', '--- a/tmp/a.env\n+++ b/tmp/b.env\n@@ -1 +1 @@\n-x\n+KEY='],
  // F19 and F24 to F26: a hunk cut or thinned by a filter, a later command's line, and a side that is no file.
  ['git diff HEAD~1 -- src/a.ts; cat config/app.yml', `${DIFF}\nmaps:\n  key: `], ['{ git diff --stat; git diff; } | head -6; grep key c.yml', '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,2 @@\n import x;\n  key: '],
  ["git diff main | grep '^[-+@]'", '--- a/.gitignore\n+++ b/.gitignore\n@@ -1 +1,2 @@\n+dist\n--- /dev/null\n+++ b/config/app.yml\n@@ -0,0 +1,2 @@\n+a: 1\n+key: '], ['diff -u <(git show main:.env) .env', '--- /dev/fd/63\n+++ .env\n@@ -1 +1 @@\n-KEY='], ['git show main:.env | diff -u - .env', '--- -\n+++ .env\n@@ -1 +1 @@\n-KEY=']];
  t('DS-1955 AC3 any diff but one git diff, git show, git log -p or gh pr diff alone names the call alone, and is still raised', callAlone(notOne), alone(notOne));
  // F34: a command piped after ps that runs a diff, or reads a file of its own.
  const piped = ['ps -o args= -p 123 | xargs git diff | grep key', "ps aux | bash -c 'git diff | grep key'", `ps aux | awk '{ system("git diff") }'`, 'ps aux | grep key saved.diff', 'ps aux | grep key | cat saved.diff', 'ps aux | grep $(git diff --name-only)'].map((c) => [c, ` ${PS}`]);
  t('DS-1955 AC3 a process list piped to a command that may print a diff names the call alone, and is still raised', callAlone(piped), alone(piped));
  t('DS-1955 AC3 a process list piped through filters alone keeps its program, though one looks for git',
    ['ps aux | grep git | grep -v grep | head -5', 'ps aux | grep "git diff" | sort || true'].map((c) => named('/w', c, `${PS}${other}`)), Array(2).fill(['in the command line of node']));
  const outside = [['git log -p', `${DIFF}\n\ncommit 1234567\n\n    src/k.ts:3: rotate `], ['git show', 'diff --cc src/a.ts\nindex 1,2..3\n--- a/src/a.ts\n+++ b/src/a.ts\n@@@ -1,1 -1,1 +1,2 @@@\n  x\n++KEY='], ['git diff', '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,9 +1,9 @@\n x\n... [90 lines truncated] ...\n+KEY=']];
  t('DS-1955 AC3 a line of one diff that no hunk covers, and a merge\'s combined diff, name the call alone', callAlone(outside), alone(outside));
  const covered = [...['git diff', 'git diff 2>&1', '# what changed\ngit diff', 'git diff main -- \\\n  src/a.ts', 'git --no-pager diff --cached', 'git -C /w -c color.ui=never diff', 'git show', 'git show --pretty=format:%s', 'git diff main -- /w/src/a.ts', "git show --format='%h: %s' HEAD -- ':!x'", "git show ':/fix: a key'", "git show 'HEAD^{/fix: src/b.ts}'",'git log -p -3', 'git log -U0 main..HEAD', 'gh pr diff 3'].map((c) => [c, HUNK]), ['git diff', PATHED],
    ['git diff', '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1 @@\n-KEY='], ['git show', '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,9 +1,9 @@\n KEY='], ['git diff', '--- a/src/a.ts\n+++ /dev/null\n@@ -1,2 +0,0 @@\n--- a/old.sql\n-KEY='],
    ['gh pr diff 3', `${DIFF}\n@@ -9 +10 @@ f()\n-x\n\\ No newline at end of file\n+KEY=`], ['git diff', '--- a/b.ts\n+++ b/b.ts\n@@ -1 +1 @@\n-x\n+y\ndiff --git a/src/a.ts b/src/a.ts\n--- /dev/null\n+++ b/src/a.ts\n@@ -0,0 +1,2 @@\n+KEY='],
    ['git diff', '--- a/src/a.ts\n+++ b/src/b.ts\n@@ -1 +1 @@\n-KEY='], ['git diff', '--- i/src/a.ts\n+++ w/src/a.ts\n@@ -1 +1 @@\n-x\n+KEY='], ['git diff --no-prefix', '--- src/a.ts\n+++ src/a.ts\n@@ -1 +1 @@\n-x\n+KEY=']];
  t('DS-1955 AC3 a key in a hunk of one diff alone is named by its file: added, removed, unchanged, in a deleted or renamed file, a second hunk or a diff cut short',
    each(covered), covered.map(([c]) => [c, 'in the file src/a.ts']));
  t('DS-1955 AC3 a command of several lines names the one file it prints, and none where two lines print',
    [['# the env\ncat .env', 'KEY='], ['cat .env\necho done', 'KEY='], ['cat .env\ncat x', 'KEY='], ['cd app\ncat .env', 'KEY='], ['ps -axo pid,command\ncat x', '901 node --key=']].map(([c, before]) => named('/w', c, `${before}${other}`)),
    [['in the file .env'], ['in the file .env'], [], [], []]);
  const LONG = '4 S ben 901 1 0 80 0 - 1234 ep_pol 10:02 ? 00:00:01', SERVER = `node s.js --key=${other}`;
  t('DS-1955 AC3 a user, or a word of a column, is never shown as the program, wherever the columns put it (F20)',
    [['ps -elf | awk 1', `${LONG} ${SERVER}`], ['ps -v', `901 S+ 0:01.00 0 0 0 5120 34000 - 0 1.2 1.0 ben ${SERVER}`], ['ps -eo pid,ppid,rss,vsz,pcpu,pmem,etime,user,args | awk "$3 > 100"', `901 1 5120 34000 0.0 0.1 01:02 ben ${SERVER}`], ['ps -eo pid,label,args', `901 my label ${SERVER}`],
      ['ps -l -o user,args', `501 901 1 4006 ben ${SERVER}`], ['ps j -o comm', `ben 901 ${SERVER}`], ['ps aux', `ben 901 0.0 0.1 1 1 ?? S 9:01AM 0:01.00 R script.r --key=${other}`], ['ps -eo pid,user', `901 ben ${SERVER}`],
      ['ps -eo user,args', other], ['ps -eo pid,lstart,args', other], ['ps', other], ['pgrep -fl x', other]].map(([c, l]) => named('/w', c, l)), Array(12).fill([]));
  t('DS-1955 AC3 the program is named past a start time of one word or two, and in the lines of each common listing',
    [['ps -eo pid,start,user,args', `901 Dec 25 ben ${SERVER}`], ['ps -eo pid,start,user,args', `901 10:02:03 ben ${SERVER}`], ['ps -eo pid,bsdstart,args', `901 Dec 25 ${SERVER}`], ['ps -eo pid,lstart,user,args', `901 Fri Dec 25 10:10:36 2026 ben ${SERVER}`], ['ps -ef', `ben 901 1 0 Dec25 ? 00:00:01 ${SERVER}`], ['ps -ef | awk 1', `501 901 1 0 9:01AM ttys001 0:01.00 ${SERVER}`],
      ['ps -eF', `ben 901 1 0 1 2 3 10:02 pts/0 00:00:01 ${SERVER}`], ['ps ax', `901 s001 S+ 0:01.00 ${SERVER}`], ['ps -A', `901 ?? 0:01.00 ${SERVER}`], ['pgrep -fl node', `901 ${SERVER}`], ['ps -eo user,pid,rss,etime,args | awk 1', `ben 901 5120 01:02 ${NODE}`],
      ['ps -elf | grep node', `${LONG} ${SERVER}`], ['ps -elf', `${LONG} ${NODE}`], ['ps -el', `4 S 1000 901 1 0 80 0 - 1234 - pts/0 00:00:01 ${SERVER}`], ['ps -elf', `4 S ben 901 1 0 80 0 - 1234 - Dec25 ? 00:00:01 ${SERVER}`], ['ps -eo pid,wchan,args', `901 ep_pol ${NODE}`],
      ['ps -elF | grep node', `4 S ben 901 1 0 80 0 - 1234 ep_pol 5120 3 10:02 pts/0 00:00:01 ${SERVER}`], ['ps -elfL', `4 S ben 901 1 901 0 5 80 0 - 1234 - 10:02 pts/0 00:00:01 ${SERVER}`], ['ps -l', `501 901 1 4006 0 31 0 435299216 12345 - S 0 ttys001 0:01.00 ${SERVER}`], ['ps -ej', `ben 901 1 901 0 1 S+ s001 0:01.00 ${SERVER}`],
      ['ps -axo pid,command \\\n  | grep node', `901 ${SERVER}`]].map(([c, l]) => named('/w', c, l)), Array(21).fill(['in the command line of node']));
  const proc = `901 ${NODE}`;
  t('DS-1955 AC3 a process list is named through every filter that keeps the start of a line',
    ['ps -axo pid,command | sort -k2 -nr | head -20', 'ps -axo pid,command | grep -E "node|python"', 'pgrep -fl "node|python"', 'ps -axo pid,command | cut -c1-200', 'ps -axo pid,command | cut -c 1-200', 'ps -axo pid,command | grep node || true',
      'ps -axo pid,command | grep node; true', 'ps -axo pid,command | grep node || echo "none"', 'cd /w && ps -axo pid,command', 'ps -p $PID -o pid,command', 'ps -p $(pgrep node) -o pid,command', 'ps -axo pid,command | grep "node$" | grep -v "$X"',
      'ps -axo pid,command | grep node\\.js # mine', 'ps -axo pid,command | tail -n +2', 'ps -axo pid,command | grep -e node -e python | uniq'].map((c) => named('/w', c, proc)), Array(15).fill(['in the command line of node']));
  t('DS-1955 AC3 a process list given by its sorted columns, quoted columns, a group or a line number names the program',
    [['ps -Ao pid=,rss=,etime=,args= | sort -k2 -nr | head -20', `901 5120 01:02 ${NODE}`], ['ps -axo "pid user command"', `901 ben node --key=${other}`], ['ps -axo user,group,command', `ben staff node --key=${other}`], ['ps -axo pid,user,command | grep -n node', `12:  901 ben node --key=${other}`]].map(([c, l]) => named('/w', c, l)),
    Array(4).fill(['in the command line of node']));
  t('DS-1955 AC3 a process list cut, joined to another command, or with columns the shell fills in shows no word as the program',
    ['ps -axo pid,command | grep -o "n.*"', 'ps -axo pid,command | cut -d/ -f3', 'ps -axo pid,command | cut -c20-', 'ps -axo pid,command | tail -c 90', 'ps -axo pid,command; cat x', 'ps -axo pid,command | grep KEY notes.txt', 'ps -axo pid,command; echo $KEY',
      `ps -axo pid,command; echo "12 ${WORD} ${other}"`, 'ps -axo $F', 'ps $FLAGS', 'ps -axo pid,command | sort x', 'ps -axo pid,command | sed s/a/b/'].map((c) => named('/w', c, `12 ${WORD} --key=${other}`)), Array(12).fill([]));
  const origin = (text) => transcriptSources(text).map((s) => s.from ?? []);
  const inGrep =(input, text, cwd = null) => origin((cwd ? line({ type: 'system', cwd }) : '') + toolUse('g1', 'Grep', input) + resultOf('g1', text));
  t('DS-1955 AC3 the Grep tool\'s line beside a match that was cut off is named by its file alone, and a word of the one file searched is not',
    [inGrep({ pattern: 'URL', '-B': 2, head_limit: 20 }, `k.yml-4-${WORD}:${other}`), inGrep({ pattern: 'URL', '-B': 2, '-n': false }, `k.yml-${WORD}:${other}`), inGrep({ pattern: 'KEY', path: '/w/creds', '-n': false }, `${WORD}:${other}`, '/w'),
      inGrep({ pattern: 'KEY', path: '/w/src' }, `src/a.ts:3:KEY=${other}`, '/w'), inGrep({ pattern: 'KEY', path: '/v/src' }, `/v/src/a.ts:3:KEY=${other}`, '/w'), inGrep({ pattern: 'KEY', path: '/w' }, `Dockerfile:3:KEY=${other}`, '/w')],
    [[['in the file k.yml']], [[]], [[]], [['in the file src/a.ts']], [['in the file /v/src/a.ts']], [['in the file Dockerfile']]]);
  t('DS-1955 AC3 the Grep tool\'s search of a folder never shows the folder as the file (F17)',
    [inGrep({ pattern: 'token', path: '.github', '-n': false, '-A': 2 }, `.github/workflows/ci.yml-  value: ${other}`, '/w'), inGrep({ pattern: 'token', path: '/w/.github', '-n': false, '-A': 2 }, `.github/ci-main.yml:token: ${other}`, '/w'),
      inGrep({ pattern: 'token', path: '/w/.github', '-n': false, '-A': 2 }, `ci-main.yml:token: ${other}`, '/w/.github'), inGrep({ pattern: 'KEY', path: '/w/.env', '-n': false }, `KEY=${other}`, '/w'),
      inGrep({ pattern: 'KEY', path: '/w/logs', '-C': 2 }, `2026-12-25/app-4-KEY=${other}`, '/w')], Array(5).fill([[]]));
  t('DS-1955 AC3 the Grep tool\'s output names its file, or the one file it searched',
    [inGrep({ pattern: 'KEY' }, `app/maps.js:3:KEY=${other}`), inGrep({ pattern: 'KEY', path: '/w/.env' }, `3:KEY=${other}`), inGrep({ pattern: 'KEY', '-C': 2 }, `app/Dockerfile-3-KEY=${other}`),
      inGrep({ pattern: 'KEY' }, `my docs/app.yml:3:KEY=${other}`), inGrep({ pattern: 'KEY', path: '/w/my docs', '-n': false }, `my docs/app.yml:KEY=${other}`, '/w')],
    [[['in the file app/maps.js']], [['in the file /w/.env']], [['in the file app/Dockerfile']], [['in the file my docs/app.yml']], [['in the file my docs/app.yml']]]);
  t('DS-1955 AC3 a process line or a file\'s line in a worker\'s own text or another command\'s output is named, and nothing else is',
    [origin(assistant(node)), origin(assistant(`app/maps.js:3:KEY=${other}`)), origin(assistant(`hunter 12 3 4 5 ${other}`)), origin(toolUse('w1', 'Write', { file_path: '/w/a.js', content: `b.js:3:${other}` }))],
    [[['in the command line of node']], [['in the file app/maps.js']], [[]], [[]]]);
}

// DS-1431 AC1 and AC2, DS-1528 AC1: a PEM private key block is a key only where its body is a whole key
// that parses. Every body that stands for a real key is generated here, never committed (DS-1528 AC5).
const pem = (b) => ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ') + `\n${b}\n` + ['-----END', 'RSA PRIVATE KEY-----'].join(' ');
const bodyOf = (p) => p.split('\n').slice(1, -1).join('\n');
const RSA = rsaKey();
const bigBody = bodyOf(pemOf(RSA, 'pkcs1'));
const bodyLines = bigBody.split('\n');
const shapedBody = `MII${body}${body}${body}`.slice(0, 64);
t('DS-1431 AC1 a placeholder PEM body (CI_PLACEHOLDER) gives nothing', keyPrefixesIn(pem('CI_PLACEHOLDER')), []);
t('DS-1431 AC1 an empty PEM block, or a long one of placeholder words, gives nothing',
  [keyPrefixesIn(pem('')), keyPrefixesIn(pem(`${'CI_PLACEHOLDER_'.repeat(10)}`))], [[], []]);
t('DS-1528 AC1 a body of base64 characters that decodes to no key gives nothing, whatever its length',
  [keyPrefixesIn(pem(shapedBody)), keyPrefixesIn(pem([shapedBody, shapedBody, shapedBody].join('\n'))), keyPrefixesIn(pem('/home/ci/studia/web/desk/bin'.repeat(4)))], [[], [], []]);
t('DS-1528 AC1 a real key cut short gives nothing, with its END line or without',
  [keyPrefixesIn(pem(bodyLines.slice(0, 10).join('\n'))), keyPrefixesIn(pem(bodyLines.slice(0, -1).join('\n')).split('-----END')[0]),
    keyPrefixesIn(pem([...bodyLines.slice(0, 5), '[... 15 lines ...]', ...bodyLines.slice(20)].join('\n')))], [[], [], []]);
t('DS-1431 AC2 a real PEM body, one with no END, the same with text printed after it and one written with \\n each give private key',
  [keyPrefixesIn(pem(bigBody)), keyPrefixesIn(pem(bigBody).split('-----END')[0]), keyPrefixesIn(`${pem(bigBody).split('-----END')[0]}exit code 0\nNext, the tests`),
    keyPrefixesIn(pem(bigBody).replace(/\n/g, '\\n'))],
  [['private key'], ['private key'], ['private key'], ['private key']]);
const locked = { cipher: 'aes-128-cbc', passphrase: 'x' };
t('DS-1528 AC1 a passphrase-protected key, PKCS1 and SEC1 with their headers and PKCS8, still gives private key, printed by grep -n too',
  [pemOf(RSA, 'pkcs1', locked), pemOf(ecKey(), 'sec1', locked), pemOf(RSA, 'pkcs8', locked), pemOf(edKey(), 'pkcs8', locked)]
    .map((p) => [keyPrefixesIn(p), keyPrefixesIn(p.split('\n').map((l, i) => `certs/k.pem:${i + 1}:${l}`).join('\n'))]),
  Array(4).fill([['private key'], ['private key']]));
t('DS-1528 AC1 a passphrase-protected PKCS8 key cut short gives nothing',
  keyPrefixesIn(pemOf(RSA, 'pkcs8', locked).split('\n').toSpliced(6, 5).join('\n')), []);
t('DS-1528 AC1 encrypted headers over a placeholder give nothing',
  keyPrefixesIn(pem(`Proc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,${'0123456789ABCDEF'.repeat(2)}\n\nCI_PLACEHOLDER`)), []);
t('DS-1528 AC1 encrypted headers over lines of filler, or an encrypted PKCS8 body with no algorithm and ciphertext in it, give nothing',
  [pem(`Proc-Type: 4,ENCRYPTED\nDEK-Info: AES-256-CBC,${'0'.repeat(32)}\n\n${'A'.repeat(64)}\n${'A'.repeat(64)}`),
    ...[Buffer.concat([Buffer.from([0x30, 0x40]), Buffer.alloc(64)]).toString('base64'), 'MASKED_FOR_SECURITY'].map((b) => pem(b).replaceAll('RSA PRIVATE', 'ENCRYPTED PRIVATE'))].map(keyPrefixesIn),
  [[], [], []]);
const ssh = opensshPem();
t('DS-1528 AC1 an OpenSSH key, which node does not parse, gives private key whole and nothing cut short',
  [keyPrefixesIn(ssh), keyPrefixesIn(ssh.replace(/\n/g, '\\n')), keyPrefixesIn([...ssh.split('\n').slice(0, 4), ssh.split('\n').at(-1)].join('\n'))],
  [['private key'], ['private key'], []]);
t('DS-1431 AC2 a placeholder block before a real one still gives private key', keyPrefixesIn(`${pem('CI_PLACEHOLDER')}\n${pem(bigBody)}`), ['private key']);
const ciYml = join(state, 'AA-70.log');
writeFileSync(ciYml, toolUse('toolu_ci', 'Read', { file_path: '/w/.github/workflows/ci.yml' })
  + resultOf('toolu_ci', `    env:\n      DEPLOY_KEY: |\n        ${pem('CI_PLACEHOLDER').split('\n').join('\n        ')}\n`));
const before = asks.length;
t('DS-1431 AC1 a session reading a committed CI placeholder PEM raises no ask',
  [scanSession({ stateDir: state, key: 'AA-70', session: 'ci1', log: ciYml, ask }), asks.length], [null, before]);
const realPem = join(state, 'AA-71.log');
writeFileSync(realPem, assistant(pem(bigBody)));
t('DS-1431 AC2 a session holding a real PEM key still asks, as today',
  [scanSession({ stateDir: state, key: 'AA-71', session: 'pem1', log: realPem, ask })?.prefixes, asks.length,
    asks.at(-1)?.includes('has a key in its transcript, starting "private key"'), asks.at(-1)?.includes(bodyLines[1].slice(0, 6))],
  [['private key'], before + 1, true, false]);

// What is recorded of a session in worktree `root` that printed `text`: its exposure line's `committed`,
// 'unchecked' where it could not be settled, or 'no row'. `began` null is a log that gives no time.
const init = (id, cwd, began = BEGAN) => line({ type: 'system', subtype: 'init', session_id: id, ...(cwd ? { cwd } : {}), ...(began ? { written_at: began } : {}) });
let scans = 0;
const verdict = (text, { root, repo = null, began, stateDir = state } = {}) => {
  const key = `BB-${++scans}`, path = join(stateDir, `${key}.log`);
  writeFileSync(path, init(key, root, began) + text);
  scanSession({ stateDir, key, session: key, log: path, ask, repo });
  const row = JSON.parse(readFileSync(exposureLog(stateDir), 'utf8').trim().split('\n').at(-1));
  return row.session !== key ? 'no row' : row.unchecked ? 'unchecked' : row.committed;
};
const call = (name, input, text, id = 'u') => toolUse(id, name, input) + resultOf(id, text);

// DS-1431 AC3: a key read from a file tracked in git at that content is committed in the repo, not leaked.
const repo = join(state, 'repo');
mkdirSync(join(repo, 'config'), { recursive: true });
const g = (...a) => execFileSync('git', ['-C', repo, ...a], { stdio: 'pipe' });
g('init', '-q');
writeFileSync(join(repo, 'config', 'deploy.pem'), `${pem(bigBody)}\n`);
writeFileSync(join(repo, 'changed.pem'), `${pem(bigBody)}\n`);
g('add', '.');
g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'keys');
// A key no commit holds, in a tracked file.
const keyBody = bodyOf(pemOf(rsaKey(), 'pkcs1'));
const uncommitted = pem(keyBody);
writeFileSync(join(repo, 'changed.pem'), `${uncommitted}\n`);
const tracked = join(repo, 'config', 'deploy.pem');
const readsCommitted = join(state, 'AA-72.log');
writeFileSync(readsCommitted, init('rd1', repo) + toolUse('toolu_r1', 'Read', { file_path: tracked }) + resultOf('toolu_r1', readFileSync(tracked, 'utf8')));
// A state of its own for each: a key asked about already is not asked about again once it is committed.
const firstAsk = scratch('key-scan-rd1-');
const committed = scanSession({ stateDir: firstAsk, key: 'AA-72', session: 'rd1', log: readsCommitted, ask });
{
  // A repo whose scans run in its standing batch, which holds every ask; a named batch comes last.
  const slug = 'acme__alerts';
  const { batchPaths } = await import('../desk/bin/desk-env.mjs');
  const { addAsk, answerAsk, readAsks } = await import('../desk/bin/asks.mjs');
  const { keepAnswer, falseAlarm } = await import('../desk/bin/key-alerts.mjs');
  const dir = batchPaths(slug).state;
  if (!dir.startsWith(home)) throw new Error(`the scratch home is not in use: ${dir}`);
  mkdirSync(join(dir, 'logs'), { recursive: true });
  const r = { slug, repo: 'alerts', stateDir: dir };
  const rows = () => readFileSync(exposureLog(dir), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const alert = (key, repo = null, path = null) => {
    let made;
    const file = path ?? join(dir, 'logs', `${key}.log`);
    if (!path) writeFileSync(file, toolResult(`KEY=${GATEWAY}`));
    scanSession({ stateDir: dir, key, session: `s-${key}`, log: file, repo, ask: (text, choice) => { made = addAsk(dir, text, Date.now(), { kind: 'security', choice }); return made; } });
    return made.ask;
  };
  const one = alert('B-1');
  t('DS-2002 an alert offers a real key or a false alarm, recommends neither, and says what each does',
    [one.options, one.recommended ?? null, one.apply_by ?? null, /Answer real-key if .* or false-alarm if /.test(one.text)], [['real-key', 'false-alarm'], null, null, true]);
  t('DS-2002 a key committed in the repo is no exposure, so its alert is no choice', alert('B-2', repo, readsCommitted).options ?? null, null);
  const answered = (a, chose, by = 'person') => keepAnswer(r, answerAsk(dir, a.id, { chose, by }));
  const before = rows();
  const reply = answered(one, 'false-alarm');
  const [first, ...rest] = rows();
  t('DS-2002 AC1 the person\'s answer is kept on its own alert\'s line, every other line as it was',
    [reply, first.answer.chose, first.answer.by, { ...first, answer: undefined }, rest], [' The phase gate leaves this alert out.', 'false-alarm', 'person', { ...before[0], answer: undefined }, before.slice(1)]);
  const three = alert('B-3'), four = alert('B-4');
  answered(three, 'real-key');
  t('DS-2002 AC5 the decider\'s answer is not kept on the line', [answered(four, 'false-alarm', 'decider'), rows().slice(-2).map((e) => e.answer?.chose ?? null)], ['', ['real-key', null]]);
  // An alert from before it was a choice: plain, answered in words that quote the key.
  const five = addAsk(dir, 'Security: worker session s-B-5 (B-5) has a key in its transcript, starting "sk-".', Date.now(), { kind: 'security' }).ask;
  addExposure(dir, { at: '2026-12-03T00:00:00.000Z', key: 'B-5', session: 's-B-5', prefixes: ['sk-'], committed: false, ask: five.id });
  const early = falseAlarm(r, five.id);
  t('DS-2002 AC6 one still open is answered first, and nothing is recorded', [early.ok, /record alerts ask:\d+ answer /.test(early.line), rows().at(-1).answer ?? null], [false, true, null]);
  answerAsk(dir, five.id, { chose: `false alarm, ${GATEWAY} is a test key` });
  const marked = falseAlarm(r, five.id);
  t('DS-2002 AC6 once answered in words, its number marks it a false alarm', [marked.ok, rows().at(-1).answer.chose, keysOf(rows().at(-1))], [true, 'false-alarm', { leaked: [], open: [], cleared: ['2026-12-03T00:00:00.000Z'] }]);
  const six = addAsk(dir, 'Security: worker session s-B-6 (B-6) has a key in its transcript, starting "sk-".', Date.now(), { kind: 'security' }).ask;
  answerAsk(dir, six.id, { chose: 'not a key' });
  t('DS-2002 AC6 an alert with no line of its own is given one', [falseAlarm(r, six.id).ok, rows().at(-1).session, rows().at(-1).ask === six.id, rows().at(-1).at === six.at], [true, 's-B-6', true, true]);
  const other = addAsk(dir, 'Security: desk stopped git here', Date.now(), { kind: 'security' }).ask;
  answerAsk(dir, other.id, { chose: 'done' });
  const count = rows().length;
  t('DS-2002 AC6 a number that is no key alert\'s is refused', [falseAlarm(r, other.id).ok, falseAlarm(r, 999).ok, rows().length === count], [false, false, true]);
  const named = batchPaths(slug, 'E-9');
  for (const d of [named.state, dirname(named.queue)]) mkdirSync(d, { recursive: true });
  writeFileSync(named.queue, '{}');
  const seven = addAsk(dir, 'Security: worker session s-B-7 (B-7) has a key in its transcript, starting "sk-".', Date.now(), { kind: 'security' }).ask;
  addExposure(named.state, { at: '2026-12-04T00:00:00.000Z', key: 'B-7', session: 's-B-7', prefixes: ['sk-'], committed: false, ask: seven.id });
  answerAsk(dir, seven.id, { chose: 'not a key' });
  t('DS-2002 AC6 an alert whose worker ran in a named batch is marked on that batch\'s line, and given no other',
    [falseAlarm(r, seven.id).ok, JSON.parse(readFileSync(exposureLog(named.state), 'utf8')).answer.chose, rows().length === count], [true, 'false-alarm', true]);
  t('DS-2002 AC8 no ask still open, log line or reply holds the matched value, though an answer quoted it',
    [readFileSync(exposureLog(dir), 'utf8'), JSON.stringify(readAsks(dir)), one.text, reply, marked.line].some((s) => s.includes(body.slice(0, 6))), false);
}
t('DS-1431 AC3 a key read from a committed file says it is committed in the repo, not leaked to the worker',
  [committed?.prefixes, asks.at(-1)?.includes('committed in the repo, not leaked to the worker'),
    asks.at(-1)?.includes('`, a key committed in the repo ("'), asks.at(-1)?.includes('Rotate it, then find how it reached the worker')],
  [['private key'], true, true, false]);
t('a key read only from a committed file is an exposure line marked committed', JSON.parse(readFileSync(exposureLog(firstAsk), 'utf8').trim().split('\n').at(-1)).committed, true);
const readsChanged = join(state, 'AA-73.log');
writeFileSync(readsChanged, init('rd2', repo) + toolUse('toolu_r2', 'Read', { file_path: join(repo, 'changed.pem') }) + resultOf('toolu_r2', readFileSync(join(repo, 'changed.pem'), 'utf8'))
  + toolUse('toolu_r3', 'Read', { file_path: tracked }) + resultOf('toolu_r3', readFileSync(tracked, 'utf8')));
scanSession({ stateDir: scratch('key-scan-rd2-'), key: 'AA-73', session: 'rd2', log: readsChanged, ask });
t('DS-1431 AC3 a key no commit holds, read from a tracked file changed since its commit, is asked as a leak, the committed key beside it named as such',
  [asks.at(-1)?.includes('Rotate it, then find how it reached the worker'), asks.at(-1)?.split('a key committed in the repo').length - 1],
  [true, 1]);

// DS-1431 review: a real key printed with something joined to each body line is still a key.
const shapes = [
  ['grep -n', bodyLines.map((l, i) => `certs/k.pem:${i + 2}:${l}`).join('\n')],
  ['a diff removing it', bodyLines.map((l) => `-${l}`).join('\n')],
  ['a diff adding it', bodyLines.map((l) => `+${l}`).join('\n')],
  ['a diff adding quoted source lines', bodyLines.map((l) => `+  "${l}\\n" +`).join('\n')],
  ['one line with spaces for newlines', bodyLines.join(' ')],
  ['CRLF lines', bodyLines.join('\r\n')],
  ['JSON with its slashes escaped', bodyLines.join('\\n').replace(/\//g, '\\/')],
  ['JSON with each + written as \\u002B', bodyLines.join('\\n').replace(/\+/g, '\\u002B')],
  ['JSON inside a JSON string, each + and / written as \\\\u002b and \\\\u002f', bodyLines.join('\\\\n').replace(/\+/g, '\\\\u002b').replace(/\//g, '\\\\u002f')],
  ['JSON with its newlines written as \\u000a', bodyLines.join('\\u000a')],
  ['Read line numbers', bodyLines.map((l, i) => `     ${i + 2}→${l}`).join('\n')],
  ['quoted source lines', bodyLines.map((l) => `  "${l}\\n" +`).join('\n')],
  ['a double-escaped \\n', bodyLines.join('\\\\n')],
  ['gh run view --log', bodyLines.map((l, i) => `build\tRun step\t2026-12-11T10:00:${String(i).padStart(2, '0')}.1234567Z ${l}`).join('\n')],
  ['docker logs -t', bodyLines.map((l) => `2026-12-11T10:00:00.123456789Z ${l}`).join('\n')],
  ['a // comment', bodyLines.map((l) => `// ${l}`).join('\n')],
  ['a line number and a space', bodyLines.map((l, i) => `${String(i + 2).padStart(6)} ${l}`).join('\n')],
];
for (const [name, b] of shapes) t(`DS-1431 AC2 a PEM body printed as ${name} gives private key`, keyPrefixesIn(pem(b)), ['private key']);
t('DS-1528 a whole key under another format\'s label gives private key', [pemOf(RSA, 'pkcs8'), pemOf(RSA, 'pkcs1'), pemOf(ecKey(), 'sec1'), pemOf(edKey(), 'pkcs8')]
  .flatMap((p) => ['PRIVATE KEY', 'RSA PRIVATE KEY', 'EC PRIVATE KEY'].map((label) => keyPrefixesIn(p.replace(/(BEGIN|END) [A-Z ]*PRIVATE KEY/g, `$1 ${label}`)))),
Array(12).fill(['private key']));
// A diff whose BEGIN and END lines are unchanged context, and whose body swaps a `-`
// placeholder for a whole key's `+` lines (or the other way round), still names the key.
const swapDiff = (p, from, to) => {
  const ls = p.trim().split('\n');
  const keyLines = ls.slice(1, -1).map((l) => `${to}${l}`);
  const swap = from === '-' ? [`-CI_PLACEHOLDER`, ...keyLines] : [...keyLines, `+CI_PLACEHOLDER`];
  return [`diff --git a/k.pem b/k.pem`, `@@ -1,3 +1,${ls.length} @@`, ` ${ls[0]}`, ...swap, ` ${ls.at(-1)}`].join('\n');
};
for (const [name, p] of [['Ed25519', pemOf(edKey(), 'pkcs8')], ['RSA', pemOf(rsaKey(), 'pkcs1')], ['OpenSSH', opensshPem()]]) {
  t(`DS-1528 a diff adding a whole ${name} key in place of a placeholder gives private key`, keyPrefixesIn(swapDiff(p, '-', '+')), ['private key']);
  t(`DS-1528 a diff removing a whole ${name} key for a placeholder gives private key`, keyPrefixesIn(swapDiff(p, '+', '-')), ['private key']);
}
// The same swap printed by a Read of the .patch, `cat -n`, `grep -n` or a log still names it.
const printings = [
  ['Read line numbers', (l, i) => `${String(i + 1).padStart(6)}→${l}`],
  ['cat -n', (l, i) => `${String(i + 1).padStart(6)}\t${l}`],
  ['grep -n', (l, i) => `x.patch:${i + 1}:${l}`],
  ['grep -n on one file', (l, i) => `${i + 1}:${l}`],
  ['grep -n on a path holding dash, digits, dash', (l, i) => `DS-1528-fix.patch:${i + 1}:${l}`],
  ['grep -n on a path holding a space', (l, i) => `my dir/x.patch:${i + 1}:${l}`],
  ['grep -n on a path holding dash, digits, dash and a space', (l, i) => `DS-1528- fix.patch:${i + 1}:${l}`],
  ['grep -n -C on a path holding dash, digits, dash and a space', (l, i) => `DS-1528- fix.patch${l[0] === '+' || l[0] === '-' ? ':' : '-'}${i + 1}${l[0] === '+' || l[0] === '-' ? ':' : '-'}${l}`],
  ['grep -n on a path holding colon, digits, colon and a space', (l, i) => `a:12: b.patch:${i + 1}:${l}`],
  ['grep -n -C, context lines with dashes', (l, i) => `DS-1528-fix.patch${l[0] === '+' || l[0] === '-' ? ':' : '-'}${i + 1}${l[0] === '+' || l[0] === '-' ? ':' : '-'}${l}`],
  ['docker logs -t', (l) => `2026-12-11T10:00:00.123456789Z ${l}`],
  ['grep -r with no line numbers', (l) => `x.patch:${l}`],
  ['grep -r -A with no line numbers', (l) => `x.patch-${l}`],
  ['grep -r -C on an absolute path', (l) => `/home/ci/studia-web/x.patch${l[0] === '+' || l[0] === '-' ? ':' : '-'}${l}`],
  ['grep -Z', (l) => `x.patch\0${l}`],
  ['git diff --color', (l) => (/^[+-]/.test(l) ? `\x1b[3${l[0] === '+' ? 2 : 1}m${l[0]}\x1b[m\x1b[3${l[0] === '+' ? 2 : 1}m${l.slice(1)}\x1b[m` : l)],
  ['git diff --word-diff', (l) => (l[0] === '+' ? `{+${l.slice(1)}+}` : l[0] === '-' ? `[-${l.slice(1)}-]` : l.slice(1))],
  ['git log -p --graph', (l) => `| * ${l}`],
  ['a merge\'s combined diff', (l) => (l[0] === ' ' ? ` ${l}` : `${l[0]}${l}`)],
  ['git blame', (l, i) => `1a2b3c4d (Ben Lee 2026-12-11 10:00:00 +0000 ${i + 1}) ${l}`],
  ['a // comment with no space', (l) => `//${l}`],
  // A run as wide as the key's own lines on every line.
  ['grep -r on a path whose first 64 characters are letters and slashes', (l) => `${'home/ci/'.repeat(8)}.patch:${l}`],
  ['a 64-digit hash before each line', (l, i) => `${String(i).padStart(64, '0a1b2c3d')} ${l}`],
  ['a 64-digit hash after each line', (l, i) => `${l} ${String(i).padStart(64, '0a1b2c3d')}`],
  ['a 64-digit hash before and after each line', (l, i) => `${String(i).padStart(64, '0a1b2c3d')} ${l} ${String(i).padStart(64, '4e5f6a7b')}`],
];
const swapKey = pemOf(rsaKey(), 'pkcs1');
for (const [name, f] of printings) {
  for (const [from, to] of [['-', '+'], ['+', '-']]) {
    t(`DS-1528 a diff swapping a whole key ${from === '-' ? 'in for' : 'out for'} a placeholder printed as ${name} gives private key`,
      keyPrefixesIn(swapDiff(swapKey, from, to).split('\n').map(f).join('\n')), ['private key']);
  }
}
// No list of printings is whole, so what is before a line must not matter. Every kind of
// key, swapped either way, is named after 60 prefixes of any characters, each ending in one base64 has not;
// the same body with a line missing, or with none of the key, never is. Seeded, so a failure repeats.
{
  let seed = 1528;
  const rand = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const any = 'abcXYZ0189/+=-:._ |()#>@~,\t→', last = '-: .|)#>@~\t→';
  const some = (chars, n) => Array.from({ length: n }, () => chars[rand(chars.length)]).join('');
  const prefixesTried = Array.from({ length: 60 }, () => `${some(any, rand(30))}${some(last, 1)}`);
  const named = (text) => prefixesTried.filter((p) => keyPrefixesIn(text.split('\n').map((l) => p + l).join('\n')).includes('private key')).length;
  for (const [name, p] of [['RSA PKCS1', swapKey], ['RSA PKCS8', pemOf(RSA, 'pkcs8')], ['EC SEC1', pemOf(ecKey(), 'sec1')], ['EC PKCS8', pemOf(ecKey(), 'pkcs8')],
    ['Ed25519', pemOf(edKey(), 'pkcs8')], ['OpenSSH', ssh], ['locked PKCS8', pemOf(RSA, 'pkcs8', locked)], ['locked PKCS1', pemOf(RSA, 'pkcs1', locked)]]) {
    t(`DS-1528 an ${name} key swapped in or out for a placeholder is named whatever is printed before each line`,
      [named(swapDiff(p, '-', '+')), named(swapDiff(p, '+', '-'))], [60, 60]);
  }
  const short = swapKey.split('\n').toSpliced(9, 1).join('\n');
  t('DS-1528 a key with a line missing, or a placeholder swapped for another, is not named whatever is printed before each line',
    [named(swapDiff(short, '-', '+')), named(swapDiff(pem('NEW_PLACEHOLDER'), '-', '+'))], [0, 0]);
}
// A first line both sides share (every Ed25519 OpenSSH key's is the same), over an old body as wide as the key.
t('DS-1528 a diff whose first body line is unchanged names the key that replaces an old body of the same width', [ssh, swapKey].map((p) => {
  const ls = p.split('\n');
  const old = Array(3).fill(`-${'Ab1/'.repeat(18).slice(0, ls[1].length)}`);
  return keyPrefixesIn([ls[0], ls[1], ...old, ...ls.slice(2, -1).map((l) => `+${l}`), ls.at(-1)].map((l) => `x.patch-${l}`).join('\n'));
}), [['private key'], ['private key']]);
// A passphrase-encrypted PKCS#1 or SEC1 key swapped in for a multi-line placeholder.
const swapLocked = (p) => {
  const ls = p.trim().split('\n');
  return [` ${ls[0]}`, '-CI_PLACEHOLDER', '-CI_PLACEHOLDER_TWO', ...ls.slice(1, -1).map((l) => `+${l}`), ` ${ls.at(-1)}`].join('\n');
};
t('DS-1528 a diff swapping a passphrase-encrypted PKCS1 or SEC1 key in for a multi-line placeholder gives private key',
  [pemOf(rsaKey(), 'pkcs1', locked), pemOf(ecKey(), 'sec1', locked)].map((p) => keyPrefixesIn(swapLocked(p))), [['private key'], ['private key']]);
// A body that never ends (no END line, then a long log) is read in good time, a key cut short at its top.
{
  const long = `${swapKey.split('\n').slice(0, 5).join('\n')}\n${Array.from({ length: 20000 }, (_, i) => `${'0123456789abcdef'.repeat(4)}  src/MIIE/MAP_${i}.mjs`).join('\n')}`;
  const began = Date.now();
  t('DS-1528 a cut-short key over a long log is not named, in under 10 seconds', [keyPrefixesIn(long), Date.now() - began < 10000], [[], true]);
}
// Passphrase headers over and over after one BEGIN line, with no ciphertext, are read in good time.
{
  const headers = pem(`Proc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,${'0123456789ABCDEF'.repeat(2)}\n`.repeat(400));
  const began = Date.now();
  t('DS-1528 passphrase headers repeated 400 times with no ciphertext give nothing, in under 2 seconds', [keyPrefixesIn(headers), Date.now() - began < 2000], [[], true]);
}
t('DS-1528 a diff swapping one placeholder for another gives nothing',
  keyPrefixesIn(pem(['-OLD_PLACEHOLDER', '+NEW_PLACEHOLDER'].join('\n'))), []);
t('DS-1431 AC1 a placeholder body printed as grep -n or quoted still gives nothing',
  [keyPrefixesIn(pem('k.pem:2:CI_PLACEHOLDER')), keyPrefixesIn(pem('"CI_PLACEHOLDER\\n" +'))], [[], []]);

// DS-1431 review: the scan only reads: no command the worker's repo config names ever runs.
const evil = join(state, 'evil');
mkdirSync(evil, { recursive: true });
const ge = (...a) => execFileSync('git', ['-C', evil, ...a], { stdio: 'pipe' });
ge('init', '-q');
writeFileSync(join(evil, 'k.pem'), `${pem(bigBody)}\n`);
ge('add', 'k.pem');
ge('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'k');
// Its key is only in an earlier commit, so both the commit checked out and the history are searched.
writeFileSync(join(evil, 'k.pem'), 'gone\n');
ge('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'gone');
writeFileSync(join(evil, '.gitattributes'), '* filter=x diff=x\n');
ge('config', 'diff.external', `touch ${join(state, 'PWNED')}`);
ge('config', 'filter.x.clean', `touch ${join(state, 'PWNED')}; cat`);
ge('config', 'diff.x.textconv', `touch ${join(state, 'PWNED')}; cat`);
ge('config', 'core.fsmonitor', `touch ${join(state, 'PWNED')}`);
const pwned = existsSync(join(state, 'PWNED'));
t('DS-1431 the scan runs none of a repo\'s filter, textconv, external diff or fsmonitor commands',
  [verdict(call('Read', { file_path: join(evil, 'k.pem') }, pem(bigBody)), { root: evil }), existsSync(join(state, 'PWNED')), pwned], [true, false, false]);
// Nor a partial clone's lazy fetch of a missing blob, which would run its remote's uploadpack.
const lazy = join(state, 'lazy');
mkdirSync(lazy, { recursive: true });
const gl = (...a) => execFileSync('git', ['-C', lazy, ...a], { stdio: 'pipe' }).toString().trim();
gl('init', '-q');
writeFileSync(join(lazy, 'k.pem'), `${pem(bigBody)}\n`);
gl('add', 'k.pem');
gl('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'k');
const blob = gl('rev-parse', 'HEAD:k.pem');
execFileSync('rm', ['-f', join(lazy, '.git', 'objects', blob.slice(0, 2), blob.slice(2))]);
gl('config', 'core.repositoryformatversion', '1');
gl('config', 'extensions.partialClone', 'origin');
gl('config', 'remote.origin.promisor', 'true');
gl('config', 'remote.origin.url', `file://${join(state, 'nowhere')}`);
gl('config', 'remote.origin.uploadpack', `touch ${join(state, 'PWNED_LAZY')}; false`);
gl('config', 'protocol.file.allow', 'always');
t('DS-1431 the scan starts no lazy fetch, so a promisor remote\'s uploadpack never runs, and a commit it cannot read leaves the key unchecked',
  [verdict(call('Read', { file_path: join(lazy, 'k.pem') }, pem(bigBody)), { root: lazy }), existsSync(join(state, 'PWNED_LAZY'))], ['unchecked', false]);

// DS-1431 review: two files read under one shown label are each judged; one leaked is not committed.
const longA = join(repo, 'UntrackedKeysFolder00001');
const longB = join(repo, 'CommittedKeysFolder00002');
mkdirSync(longA, { recursive: true });
mkdirSync(longB, { recursive: true });
writeFileSync(join(longA, 'k.pem'), `${uncommitted}\n`);
writeFileSync(join(longB, 'k.pem'), `${pem(bigBody)}\n`);
g('add', 'CommittedKeysFolder00002');
g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'b');
const sameLabel = join(state, 'AA-74.log');
writeFileSync(sameLabel, init('rd3', repo) + toolUse('toolu_a', 'Read', { file_path: join(longA, 'k.pem') }) + resultOf('toolu_a', readFileSync(join(longA, 'k.pem'), 'utf8'))
  + toolUse('toolu_b', 'Read', { file_path: join(longB, 'k.pem') }) + resultOf('toolu_b', readFileSync(join(longB, 'k.pem'), 'utf8'))
  + toolUse('toolu_c', 'Read', { file_path: join(longB, 'k.pem') }) + resultOf('toolu_c', 'nothing'));
const labelled = transcriptSources(readFileSync(sameLabel, 'utf8'));
t('DS-1431 files read under one label are kept apart, each with its own keys',
  [labelled.length, [...new Set(labelled[0]?.held.map((h) => h.file))]], [1, [join(longA, 'k.pem'), join(longB, 'k.pem')]]);
scanSession({ stateDir: state, key: 'AA-74', session: 'rd3', log: sameLabel, ask });
t('DS-1431 AC3 a label shared by an untracked key and a committed one is asked as a leak',
  [asks.at(-1)?.includes('Rotate it, then find how it reached the worker'), asks.at(-1)?.includes('committed in the repo')], [true, false]);

// DS-1431 review round 4, F1: a placeholder printed by grep with an absolute path before each line is no
// key: the path's letters and `/` are base64's, but no key holds a `:` or `-`.
const ciPath = '/home/runner/work/studia-web/studia-web/.github/workflows/ci.yml';
const grepPlaceholder = (sep) => [`${ciPath}${sep}471${sep}          ${['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ')}`,
  `${ciPath}${sep}472${sep}          CI_PLACEHOLDER`, `${ciPath}${sep}473${sep}          CI_PLACEHOLDER`,
  `${ciPath}${sep}474${sep}          ${['-----END', 'RSA PRIVATE KEY-----'].join(' ')}`].join('\n');
t('DS-1431 AC1 a placeholder PEM printed by grep -n or with grep context lines, absolute paths before each line, gives nothing',
  [keyPrefixesIn(grepPlaceholder(':')), keyPrefixesIn(grepPlaceholder('-')), keyPrefixesIn(grepPlaceholder(':').replace(/\n/g, '\\n'))], [[], [], []]);
t('DS-1431 AC2 a real key printed by grep -n with absolute paths still gives private key',
  keyPrefixesIn(pem(bodyLines.map((l, i) => `${ciPath}:${i + 2}:${l}`).join('\n'))), ['private key']);

// F2: a committed file whose key was swapped for another of the same kind, read, then put back is not
// committed: the key that was read must be the one in HEAD.
const otherBody = bodyOf(pemOf(rsaKey(), 'pkcs1'));
const swapped = join(repo, 'fixture.pem');
writeFileSync(swapped, `${pem(otherBody)}\n`);
g('add', 'fixture.pem');
g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'fixture');
const leakedRead = uncommitted;
t('DS-1431 AC3 a file put back after a different key of the same kind was read from it is not committed',
  [leakedRead, readFileSync(swapped, 'utf8')].map((text) => verdict(call('Read', { file_path: swapped }, text), { root: repo })), [false, true]);
const swapLog = join(state, 'AA-75.log');
writeFileSync(swapLog, init('rd4', repo) + toolUse('toolu_s', 'Read', { file_path: swapped }) + resultOf('toolu_s', leakedRead));
scanSession({ stateDir: state, key: 'AA-75', session: 'rd4', log: swapLog, ask });
t('DS-1431 AC3 that read is asked as a leak, and the ask holds none of the key',
  [asks.at(-1)?.includes('Rotate it, then find how it reached the worker'), asks.at(-1)?.includes('committed in the repo'),
    [keyBody.split('\n')[1].slice(0, 16), otherBody.split('\n')[1].slice(0, 16)].some((b) => asks.at(-1)?.includes(b)),
    readFileSync(keyScanPath(state), 'utf8').includes(keyBody.split('\n')[1].slice(0, 16))], [true, false, false, false]);

// AC3: a Bash command that prints one file is a file read too.
t('DS-1431 AC3 fileRead takes one plain read of one file, and nothing else',
  [fileRead('Bash', { command: `cat ${tracked}` }), fileRead('Bash', { command: 'head -n 40 config/deploy.pem' }, repo),
    fileRead('Bash', { command: "sed -n '1,9p' config/deploy.pem" }, repo), fileRead('Bash', { command: 'tail -20 /a/k.pem' }),
    fileRead('Bash', { command: 'cat config/deploy.pem' }), fileRead('Bash', { command: 'cat /a /b' }), fileRead('Bash', { command: 'cat /a | head' }),
    fileRead('Bash', { command: 'cat $HOME/k' }), fileRead('Bash', { command: 'cd x && cat k' }), fileRead('Bash', { command: 'grep -r KEY /a' }),
    fileRead('Bash', { command: 'toString /a' })],
  [tracked, tracked, tracked, '/a/k.pem', null, null, null, null, null, null, null]);
const bashReads = join(state, 'AA-76.log');
writeFileSync(bashReads, init('sh1', repo)
  + toolUse('toolu_h1', 'Bash', { command: 'cat config/deploy.pem' }) + resultOf('toolu_h1', readFileSync(tracked, 'utf8')));
scanSession({ stateDir: scratch('key-scan-sh1-'), key: 'AA-76', session: 'sh1', log: bashReads, ask });
t('DS-1431 AC3 a committed key printed by cat (a path relative to the session\'s cwd) says it is committed',
  [asks.at(-1)?.includes('committed in the repo, not leaked to the worker'), asks.at(-1)?.includes('Bash `cat …`, a key committed in the repo')],
  [true, true]);

// AC3: every file read is checked, however many.
const many = join(state, 'AA-77.log');
mkdirSync(join(repo, 'many'), { recursive: true });
for (let i = 0; i < 25; i++) writeFileSync(join(repo, 'many', `k${i}.pem`), `${pem(bigBody)}\n`);
g('add', 'many');
g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'many');
writeFileSync(many, init('rd5', repo) + Array.from({ length: 25 }, (_, i) => toolUse(`toolu_m${i}`, 'Read', { file_path: join(repo, 'many', `k${i}.pem`) })
  + resultOf(`toolu_m${i}`, readFileSync(join(repo, 'many', `k${i}.pem`), 'utf8'))).join(''));
const all = scanSession({ stateDir: scratch('key-scan-rd5-'), key: 'AA-77', session: 'rd5', log: many, ask });
t('DS-1431 AC3 25 committed files read are each found committed', [all?.sources?.length, all?.sources?.every((s) => s.committed),
  asks.at(-1)?.includes('committed in the repo, not leaked to the worker')], [25, true, true]);

// Review of 3e25fd4, S1: a token whose body `-` and `_` cut into short runs (glpat-) is judged by the
// token that was read too, not only its kind.
const tok = (a, b) => `glpat-${a}_${b}-x1Y2`;
const fixtureTok = tok('Ab3dEf7hIj', 'Kl9nOp2r');
const leakedTok = tok('Zy8xWv6uTs', 'Rq4pOn1m');
t('both tokens are named glpat- and hold no run of 16', [keyPrefixesIn(fixtureTok), keyPrefixesIn(leakedTok), /[A-Za-z0-9+/]{16,}/.test(leakedTok)],
  [['glpat-'], ['glpat-'], false]);
const tokFile = join(repo, 'gitlab.env.example');
writeFileSync(tokFile, `GITLAB_TOKEN=${fixtureTok}\n`);
g('add', 'gitlab.env.example');
g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'tok');
t('DS-1431 AC3 a committed glpat- file read with a different token of that kind is not committed; with its own it is',
  [leakedTok, fixtureTok].map((x) => verdict(call('Read', { file_path: tokFile }, `     1→GITLAB_TOKEN=${x}`), { root: repo })), [false, true]);
const tokLog = join(state, 'AA-78.log');
writeFileSync(tokLog, init('rd6', repo) + toolUse('toolu_t', 'Read', { file_path: tokFile }) + resultOf('toolu_t', `     1→GITLAB_TOKEN=${leakedTok}`));
scanSession({ stateDir: state, key: 'AA-78', session: 'rd6', log: tokLog, ask });
t('DS-1431 AC3 that read is asked as a leak, holding none of either token',
  [asks.at(-1)?.includes('Rotate it, then find how it reached the worker'), asks.at(-1)?.includes('committed in the repo'),
    [leakedTok, fixtureTok, 'Zy8xWv6uTs'].some((x) => asks.at(-1)?.includes(x))], [true, false, false]);

// DS-1528 AC4: each kind of real key, however it is printed, is still named.
const EC = ecKey();
const ED = edKey();
const PK = ['private key'];
const ACCOUNT = ['private key', 'service account'];
const numbered = (text, prefix) => text.split('\n').map((l, i) => `${prefix(i + 1)}${l}`).join('\n');
for (const [name, p] of [['RSA 2048 PKCS1', pemOf(RSA, 'pkcs1')], ['RSA 2048 PKCS8', pemOf(RSA, 'pkcs8')], ['EC P-256 SEC1', pemOf(EC, 'sec1')],
  ['EC P-256 PKCS8', pemOf(EC, 'pkcs8')], ['Ed25519 PKCS8', pemOf(ED, 'pkcs8')]]) {
  const escaped = JSON.stringify(p);
  t(`DS-1528 AC4 an ${name} key printed raw, JSON-escaped once and twice, by grep -n and by Read gives private key`,
    [p, escaped, JSON.stringify(escaped), numbered(p, (n) => `certs/k.pem:${n}:`), numbered(p, (n) => `     ${n}→`), numbered(p, (n) => `${n}\t`)].map(keyPrefixesIn),
    Array(6).fill(PK));
  const account = { type: 'service_account', project_id: 'p', private_key_id: '0a1b', private_key: `${p}\n`, client_email: 'a@p.iam.gserviceaccount.com' };
  const pretty = JSON.stringify(account, null, 2);
  const sorted = JSON.stringify(Object.fromEntries(Object.entries(account).sort(([a], [b]) => (a < b ? -1 : 1))));
  t(`DS-1528 AC4 a service account holding an ${name} key, pretty, on one line, with its type last, JSON-escaped and by grep -n, gives service account too`,
    [pretty, JSON.stringify(account), sorted, JSON.stringify(pretty), numbered(pretty, (n) => `gcp/sa.json:${n}:`)].map(keyPrefixesIn), Array(5).fill(ACCOUNT));
}
// DS-1528 AC2: the type alone, beside a private_key that is no key, or in another object, is no service account.
const typeOnly = { type: 'service_account', project_id: 'p' };
t('DS-1528 AC2 a service account type with no private_key, or one holding a placeholder, gives nothing',
  [keyPrefixesIn(JSON.stringify(typeOnly)), keyPrefixesIn(JSON.stringify({ ...typeOnly, private_key: 'abc' })),
    keyPrefixesIn(JSON.stringify({ ...typeOnly, private_key: pem('CI_PLACEHOLDER') }))], [[], [], []]);
t('DS-1528 AC2 a real key outside the service account\'s private_key is a private key only',
  [keyPrefixesIn(`${JSON.stringify(typeOnly)}\n${pem(bigBody)}`), keyPrefixesIn(JSON.stringify([typeOnly, { private_key: pem(bigBody) }]))], [PK, PK]);

// DS-1528 AC3: what a worker on the scanner prints of its own files is no key: whole, numbered as Read and
// grep do, as a diff, as an edit's input, and any part of one (sed, head, a Read with an offset).
const ROOT = join(import.meta.dirname, '..');
for (const file of ['tests/test_key_scan.mjs', 'desk/bin/env-secrets.mjs', 'desk/bin/pass/key-scan.mjs']) {
  const src = readFileSync(join(ROOT, file), 'utf8');
  const lines = src.split('\n');
  const parts = [src];
  for (let i = 0; i < lines.length; i += 20) parts.push(lines.slice(i, i + 40).join('\n'));
  const printed = parts.flatMap((p) => [p, JSON.stringify(p), numbered(p, (n) => `${n}\t`), numbered(p, (n) => `${join(ROOT, file)}:${n}:`),
    numbered(p, (n) => `${file}-${n}-`), numbered(p, () => '+'), numbered(p, () => '-')]);
  const matches = lines.filter((l) => /PRIVATE|private|service_account|BEGIN/.test(l));
  t(`DS-1528 AC3 ${file} read, grepped, diffed or edited gives nothing`,
    [...new Set([...printed, matches.join('\n'), numbered(matches.join('\n'), (n) => `${file}:${n}:`)].flatMap(keyPrefixesIn))], []);
}
// DS-1528 AC5: no tracked file holds a PEM body that is a key.
const trackedFiles = execFileSync('git', ['-C', ROOT, 'grep', '-lI', '-e', 'PRIVATE KEY-----'], { encoding: 'utf8' }).trim().split('\n');
t('DS-1528 AC5 no file tracked in this repo holds a private key', [trackedFiles.length > 0,
  trackedFiles.filter((f) => keyPrefixesIn(readFileSync(join(ROOT, f), 'utf8')).some((p) => ACCOUNT.includes(p)))], [true, []]);

// DS-1589: a placeholder is no key: too short, one unit over and over, characters in order, few different
// ones, plain words, or a service account with no key in it.
const abc = 'abcdefghijklmnopqrstuvwxyz';
const placeholders = [
  ['a short body', `sk-abc xoxb-1 sk_live_1`],
  ['letters in order', `sk-${abc}`], ['letters in order after a label', `sk-proj-${abc.slice(0, 16)}1`],
  ['digits in order', `xoxb-${'1234567890'.repeat(2)}`], ['one character repeated', `sk-${'x'.repeat(40)}`],
  ['one character repeated, a GitHub token', `ghp_${'X'.repeat(36)}`],
  ['two characters in turn, a GitHub token', `ghp_${'ab'.repeat(18)}`], ['a word over and over', `glpat-${'changeme'.repeat(4)}`],
  ['letters in reverse order', `sk-${[...abc].reverse().join('')}`], ['digits counting down', `xoxb-${'9876543210'.repeat(3)}`],
  ['groups of one digit, then one letter', `xoxb-${'0'.repeat(12)}-${'0'.repeat(12)}-${'x'.repeat(24)}`],
  ['groups of digits in order, then letters in order', `xoxb-123456789012-1234567890123-${abc.slice(0, 24)}`],
  ['groups of 12 of five characters', `xoxb-${['1', '2', '3', 'a', 'b'].map((c) => c.repeat(12)).join('-')}`],
  ['plain words', 'xoxb-your-slack-bot-token-goes-here GROQ=gsk_YOUR_GROQ_API_KEY_GOES_HERE'],
  ['a Slack webhook with one letter for its secret', `https://hooks.slack.com/services/T00000000/B00000000/${'X'.repeat(24)}`],
  ['a Slack workflow webhook with one letter for its secret', `https://hooks.slack.com/workflows/T0123ABCD/A0123ABCD/123456789012345678/${'x'.repeat(24)}`],
  ['a Discord webhook with one letter for its token', `https://discord.com/api/webhooks/123456789012345678/${'x'.repeat(68)}`],
  ['a Doppler token of one letter', `dp.st.prd.${'x'.repeat(20)}`], ['an Airtable token of one digit', `pat${'X'.repeat(14)}.${'0'.repeat(64)}`],
  ['a PEM body of one letter', pem('A'.repeat(64))], ['a PEM body of one letter, over lines', pem(Array(4).fill('A'.repeat(64)).join('\n'))],
  ['a PEM body of five letters', pem(['a', 'b', 'c', 'd', 'e'].map((c) => c.repeat(14)).join(''))],
  ['a short body before a written newline','sk-1\\nLOG_LEVEL=debug\\nPORT=3000'],
  ['a service account with no private_key', '{"type": "service_account", "project_id": "p"}'],
  ['a service account with a stub private_key', '{"type": "service_account", "private_key": "abc"}'],
];
for (const [name, text] of placeholders) t(`DS-1589 AC1 ${name} gives nothing`, keyPrefixesIn(text), []);
t('DS-1589 AC1 a key joined to letters in order is still a key', keyPrefixesIn(`sk-${abc}${body}`), ['sk-']);
t('DS-1589 AC1 a real secret beside placeholder ids or labels is still a key',
  [`xoxb-${'0'.repeat(12)}-${'0'.repeat(12)}-${body}`, `dp.st.xxxx.${body}`, `https://hooks.slack.com/services/T00000000/B00000000/${body}`].map(keyPrefixesIn),
  [['xoxb-'], ['dp.'], ['https://hooks.slack.com/']]);
// Generated bodies, in the alphabets and lengths providers use, are never taken for placeholders.
const missed = [];
for (const [alphabet, n] of [['0123456789abcdef', 32], ['0123456789abcdef', 64], [`${abc}0123456789`, 24], [`${abc}${abc.toUpperCase()}0123456789`, 24]]) {
  for (let k = 0; k < 2000; k++) {
    const key = `glpat-${Array.from({ length: n }, () => alphabet[randomInt(alphabet.length)]).join('')}`;
    if (keyPrefixesIn(key)[0] !== 'glpat-') missed.push(n);
  }
}
t('DS-1589 AC1 8000 generated bodies are all still keys', missed, []);
const account = JSON.stringify({ type: 'service_account', private_key_id: 'x', private_key: `${pem(bigBody)}\n` }, null, 2);
t('DS-1589 AC1 a key before a written newline is still a key', keyPrefixesIn(`sk-${body}\\nLOG_LEVEL=debug`), ['sk-']);
t('DS-1589 a service account holding its private key is still one, as a file, inside a JSON string and with its fields in the other order',
  [keyPrefixesIn(account), keyPrefixesIn(JSON.stringify(account)), keyPrefixesIn(JSON.stringify({ private_key: pem(bigBody), type: 'service_account' }))],
  Array(3).fill(['private key', 'service account']));
t('DS-1589 a stub service account beside another private key is named by that key only',
  keyPrefixesIn(`{"type": "service_account"}\n${pem(bigBody)}`), ['private key']);
const scanner = new URL('./test_env_secrets.mjs', import.meta.url).pathname;
const scannerText = readFileSync(scanner, 'utf8');
const ownTests = join(state, 'AA-79.log');
writeFileSync(ownTests, toolUse('toolu_o1', 'Read', { file_path: scanner })
  + resultOf('toolu_o1', scannerText.split('\n').map((l, i) => `${i + 1}\t${l}`).join('\n'))
  + toolUse('toolu_o2', 'Bash', { command: `cat ${scanner}` }) + resultOf('toolu_o2', scannerText));
const asked = asks.length;
t('DS-1589 AC2 a session that read tests/test_env_secrets.mjs raises no ask',
  [transcriptKeys(readFileSync(ownTests, 'utf8')), scanSession({ stateDir: state, key: 'AA-79', session: 'own1', log: ownTests, ask }), asks.length], [[], null, asked]);

// DS-1191: a key printed any way but a read of one file is looked for in the worktree's commit, then in the
// pushed commits. `main` is the main checkout, `wt` a worktree of it.
{
  const main = join(state, 'main'), wt = join(state, 'wt');
  mkdirSync(join(main, 'tests'), { recursive: true });
  const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'pipe' }).toString();
  const commit = (dir, file, text) => { writeFileSync(join(dir, file), text); git(dir, 'add', '.'); git(dir, 'commit', '-qm', file); };
  const fake = (...p) => `sk-${['Q7w2E9', ...p].join('')}`;
  const FIXTURE = fake('r4T1y6', 'U3i8O5', 'p0A2s7'), OLD = fake('z9X8c7', 'V6b5N4', 'm3L2k1'), LEAK = fake('j1H2g3', 'F4d5S6', 'a7P8o9');
  const source = (b) => `const pem = '${pem(b).replace(/\n/g, '\\n')}';\n`;
  git(state, 'init', '-q', main);
  commit(main, 'tests/gone.mjs', `const KEY = '${OLD}';\n`);
  commit(main, 'tests/gone.mjs', 'const KEY = null;\n');
  commit(main, 'tests/a.mjs', `const KEY = '${FIXTURE}';\n${source(bigBody)}const aLongerIdentifierThanSixteen = 1;\n`);
  git(main, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(main, 'worktree', 'add', '-q', '-b', 'fix/x', wt);
  // What scanSession records of a session in worktree `wt` whose one call `name` `input` printed `text`.
  const scan = (name, input, text, { top, ...o } = {}) => verdict(toolUse('u', name, input)
    + line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'u', content: text }] }, tool_use_result: top ?? { stdout: text } }), { root: wt, repo: main, ...o });
  const bash = (command, text, o) => scan('Bash', { command }, text, o);
  const grepped = `tests/a.mjs:1:const KEY = '${FIXTURE}';\ntests/a.mjs:2:${source(bigBody)}`;
  t('DS-1191 a committed key printed by grep, through a pipe or not, is committed, not leaked',
    [bash('grep -rn KEY tests', grepped), bash('grep -rn KEY tests | head -5', grepped), bash('grep -rn --color KEY tests', grepped.replace(FIXTURE, `\x1b[31m${FIXTURE}\x1b[m`))],
    [true, true, true]);
  bash('grep -rn KEY tests', grepped, { stateDir: scratch('key-scan-first-') });
  t('DS-1191 and its ask says so', [asks.at(-1)?.includes('It is committed in the repo, not leaked to the worker'), asks.at(-1)?.includes('`, a key committed in the repo ("')], [true, true]);
  // The lookup reads a body as the namer does: its marks and escapes are no part of the key.
  const printedAs = (b, f) => pem(b).split('\n').map((l) => (l.startsWith('-----') ? l : f(l))).join('\n');
  const marks = [(l) => `{+${l}+}`, (l) => `[-${l}-]`, (l) => `\x1b[32m+\x1b[m\x1b[32m${l}\x1b[m`, (l) => `\\u001b[31m${l}\\u001b[m`,
    (l) => l.replace(/\+/g, '\\u002B').replace(/\//g, '\\/')];
  t('DS-1528 a committed key printed by a word diff, in colour or with its characters escaped is committed; a key in no commit printed so is a leak',
    marks.map((f) => [bash('git diff', printedAs(bigBody, f)), bash('git diff', printedAs(otherBody, f))]), Array(marks.length).fill([true, false]));
  t('DS-1589 a placeholder PEM body printed beside a committed key leaves it committed, filler alone or after a real-looking start',
    [pem('A'.repeat(256)), pem(`MIIEvQIBADANBgkqhkiG9w0BAQEFAASC${'A'.repeat(200)}`)].map((p) => bash('grep -rn KEY tests; cat k.pem', `${grepped}\n${p}`)), [true, true]);
  t('DS-1528 a PEM body that decodes to no key, or a service account type with no key, printed beside a committed key leaves it committed',
    [pem([shapedBody, shapedBody].join('\n')), '{"type": "service_account", "private_key": "abc"}'].map((p) => bash('grep -rn KEY tests; cat x', `${grepped}\n${p}`)), [true, true]);
  t('DS-1191 a grep of the BEGIN line alone, with no END line after it, is judged by the key under it, not by what was printed next',
    bash('grep -A3 BEGIN k.pem; ls', `${pem(bigBody).split('\n-----END')[0]}\n--\nSomeOther1IdentifierPrintedByTheNextCommand\n`), true);
  writeFileSync(join(wt, 'tests', 'a.mjs'), `const KEY = '${FIXTURE}';\n// moved\n${source(bigBody)}`);
  t('DS-1191 a committed key printed by git diff or git show is committed, the file changed since',
    [bash('git diff', git(wt, 'diff', '-U9')), bash('git show HEAD', git(wt, 'show', 'HEAD')), bash('git diff', `+${pem(bigBody).replace(/\n/g, '\n+')}`)], [true, true, true]);
  const edit = { file_path: join(wt, 'tests', 'a.mjs'), old_string: `const KEY = '${FIXTURE}';`, new_string: `export const KEY = '${FIXTURE}';` };
  t('DS-1191 a committed key in an Edit\'s input and result is committed',
    scan('Edit', edit, `1→export const KEY = '${FIXTURE}';`, { top: { oldString: edit.old_string, newString: edit.new_string, originalFile: grepped } }), true);
  t('DS-1191 a key only an earlier pushed commit holds, printed by git log -p, is committed; with no checkout at all to look in it is not',
    [bash('git log -p', `-const KEY = '${OLD}';`), bash('git log -p', `-const KEY = '${OLD}';`, { repo: null, root: null })], [true, false]);
  const GONE_BINARY = fake('b5N6m7', 'Q8w9E1', 'r2T3y4'), KEPT_BINARY = fake('c6V7b8', 'N9m1L2', 'k3J4h5');
  commit(main, 'gone.bin', `\0\n${GONE_BINARY}\n`);
  commit(main, 'gone.bin', '\0\n');
  commit(main, 'kept.bin', `\0\n${KEPT_BINARY}\n`);
  git(main, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(wt, 'reset', '-q', '--soft', 'origin/main');
  t('the history search never diffs a binary file as text, which takes git tens of GB; a key in one at the last commit is still committed',
    [bash('strings gone.bin', GONE_BINARY), bash('strings kept.bin', KEPT_BINARY)], [false, true]);
  git(wt, 'reset', '-q', '--soft', 'HEAD~3');
  t('DS-1191 a committed key printed once the worktree is gone is found in the pushed commits', bash('grep -rn KEY .', grepped, { root: join(state, 'gone') }), true);
  t('DS-1191 a key in no commit is an exposure, beside a committed one or not, whatever printed it',
    [bash('printenv', `KEY=${LEAK}`), bash('grep -rn KEY . | head', `${grepped}\n.env:1:KEY=${LEAK}`), bash('cat k.pem | head', pem(otherBody))], [false, false, false]);
  // DS-1528: a PEM body that decodes to no key is no key at all, so nothing is recorded for it.
  t('DS-1191 one that cannot be settled is unchecked: its worktree gone and in no pushed commit; a PEM body of identifiers is no key',
    [bash('printenv', `KEY=${LEAK}`, { root: join(state, 'gone') }), bash('grep BEGIN x', pem(Array(5).fill('someIdentifierOfNoCommit').join('\n')))], ['unchecked', 'no row']);
  t('DS-1191 a Read of a committed file the worker then changed is committed, judged from the pushed commits',
    scan('Read', { file_path: join(wt, 'tests', 'a.mjs') }, `     1→const KEY = '${FIXTURE}';`), true);
  // Round 4 of the review: a plain read of one file is judged by the key in it too.
  const saved = join(state, 'tool-results', 'out.txt');
  t('DS-1191 a committed key in a saved command output, Read from outside the worktree, is committed; a key in no commit there is an exposure',
    [scan('Read', { file_path: saved }, grepped), scan('Read', { file_path: saved }, `KEY=${LEAK}`)], [true, false]);
  const a = join(wt, 'tests', 'a.mjs');
  const twice = (key) => call('Read', { file_path: a }, `1→const KEY = '${key}';\n2→const aLongerIdentifierThanSixteen = 1;`, 'r1')
    + call('Edit', { file_path: a, old_string: 'aLongerIdentifierThanSixteen', new_string: 'anotherIdentifierInNoCommit' }, 'ok', 'e1')
    + call('Read', { file_path: a }, `1→const KEY = '${key}';\n2→const anotherIdentifierInNoCommit = 1;`, 'r2');
  t('DS-1191 a committed key read, the file edited and read again, is committed; a key in no commit read so is an exposure',
    [verdict(twice(FIXTURE), { root: wt, repo: main }), verdict(twice(LEAK), { root: wt, repo: main })], [true, false]);
  t('DS-1191 a committed key read from a clone of another repo is committed', scan('Read', { file_path: tokFile }, `GITLAB_TOKEN=${fixtureTok}`), true);

  // A git read that failed settles nothing.
  t('DS-1191 a git read that failed leaves a key unchecked, the worktree standing, however it was printed',
    [scan('Read', { file_path: join(wt, '.env') }, `KEY=${LEAK}`, { repo: state }), bash('printenv', `KEY=${LEAK}`, { repo: state })], ['unchecked', 'unchecked']);

  // A private key's body replaced, and replaced again, under a BEGIN line that stayed.
  const body2 = bodyOf(pemOf(rsaKey(), 'pkcs1')), body3 = bodyOf(pemOf(rsaKey(), 'pkcs1'));
  for (const b of [body2, body3, 'none']) commit(main, 'tests/k.pem', `${pem(b)}\n`);
  git(main, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  t('DS-1191 each body a committed private key had is found', [bash('git log -p', pem(body2)), bash('git log -p', pem(body3))], [true, true]);

  // Every Ed25519 key starts with the same 21 characters. One whose own are cut short by escapes is not judged
  // by those: `own` is in no commit, `theirs`, which shares its first 22, is.
  const [edBody, edOther] = [edKey(), edKey()].map((k) => bodyOf(pemOf(k, 'pkcs8')).replace(/[+/]/g, 'x'));
  for (const [name, char, written] of [['+ as \\u002B', '+', '\\u002B'], ['/ as \\/', '/', '\\/']]) {
    const own = [...edBody].map((c, i) => ([22, 36, 50].includes(i) ? char : c)).join('');
    const theirs = [...`${edBody.slice(0, 22)}${edOther.slice(22)}`].map((c, i) => ([30, 44].includes(i) ? char : c)).join('');
    commit(main, 'tests/ed.pem', `${pem(theirs)}\n`);
    git(main, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    t(`DS-1528 an Ed25519 key in no commit, each ${name}, is a leak beside a committed key with the same start, and that one printed so is committed`,
      [own, theirs].map((b) => bash('cat k.json', pem(b.replaceAll(char, written)))), [false, true]);
  }

  // A key printed with no END line is looked for by its own text alone, never by what was printed after it:
  // here a path whose escaped slashes make it one long run with a digit and letters of both cases.
  const PATH = '\\/api\\/v1\\/WorkerHealth';
  const [edPem, sshPem, edLeak] = [pemOf(edKey(), 'pkcs8'), opensshPem(), pemOf(edKey(), 'pkcs8')];
  commit(main, 'tests/open.pem', `${edPem}\n${sshPem}\n`);
  git(main, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const open = (p) => p.split('\n-----END')[0];
  t('DS-1528 a committed key printed with no END line, an escaped path after it on its last line or the next, is committed; a key in no commit printed so is a leak',
    [`${open(edPem)} ${PATH}`, `${open(edPem)}\n${PATH}`, `${open(sshPem)}\n\n"url":"${PATH}"`, `${open(edLeak)}\n${PATH}`].map((p) => bash('cat k.json', p)),
    [true, true, true, false]);
  // A diff that swaps one key for another prints both in one body, under the BEGIN and END lines they share:
  // each is looked up, so a key in no commit swapped in or out is a leak, and two committed keys are committed.
  const lines = (p) => p.split('\n').slice(1, -1);
  const swapped = (from, to) => [edPem.split('\n')[0], ...lines(from).map((l) => `-${l}`), ...lines(to).map((l) => `+${l}`), edPem.split('\n').at(-1)].join('\n');
  const edPem2 = pemOf(edKey(), 'pkcs8');
  commit(main, 'tests/open2.pem', `${edPem2}\n`);
  git(main, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  t('DS-1528 a diff swapping a committed key for one in no commit is a leak, either way; swapping two committed keys is committed',
    [swapped(edPem, edLeak), swapped(edLeak, edPem), swapped(edPem, edPem2)].map((p) => bash('git diff', p)), [false, false, true]);
  // Two OpenSSH Ed25519 keys share their first line, which the diff prints once, as context; a committed
  // PKCS#1 key swapped for one under a passphrase prints its headers and ciphertext, which open as no key.
  const sshLeak = opensshPem();
  const rotated = [sshPem.split('\n')[0], ` ${lines(sshPem)[0]}`, ...lines(sshPem).slice(1).map((l) => `-${l}`), ...lines(sshLeak).slice(1).map((l) => `+${l}`), sshPem.split('\n').at(-1)].join('\n');
  const locked = rsaKey().export({ type: 'pkcs1', format: 'pem', cipher: 'aes-128-cbc', passphrase: 'not-a-secret' }).trim();
  const relocked = [pem(bigBody).split('\n')[0], ...bigBody.split('\n').map((l) => `-${l}`), ...lines(locked).map((l) => `+${l}`), pem(bigBody).split('\n').at(-1)].join('\n');
  t('DS-1528 a committed OpenSSH key rotated to one in no commit, or a committed key swapped for one under a passphrase, is a leak',
    [lines(sshPem)[0] === lines(sshLeak)[0], bash('git diff', rotated), bash('git diff', relocked)], [true, false, false]);
  // The same rotation of keys of more than TRIES lines, as RSA keys of 8192 bits are.
  const [longPem, longLeak] = [opensshPem(undefined, 'c'.repeat(5000)), opensshPem(undefined, 'c'.repeat(5000))];
  commit(main, 'tests/long.pem', `${longPem}\n`);
  git(main, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const longRotated = [longPem.split('\n')[0], ` ${lines(longPem)[0]}`, ...lines(longPem).slice(1).map((l) => `-${l}`), ...lines(longLeak).slice(1).map((l) => `+${l}`), longPem.split('\n').at(-1)].join('\n');
  t('DS-1528 a committed OpenSSH key of more than 64 lines rotated to one in no commit is a leak',
    [lines(longPem).length > 64, bash('git diff', longRotated)], [true, false]);
  // Two keys under a passphrase, one rotated for the other: the diff prints their shared Proc-Type line and the
  // blank line after the headers as context, each key's DEK-Info and ciphertext as its own lines.
  const lockedOf = () => rsaKey().export({ type: 'pkcs1', format: 'pem', cipher: 'aes-128-cbc', passphrase: 'not-a-secret' }).trim();
  const [kept, gone] = [lockedOf(), lockedOf()];
  commit(main, 'tests/locked.pem', `${kept}\n`);
  git(main, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const parts = (p) => { const ls = lines(p); const blank = ls.indexOf(''); return { head: ls.slice(0, blank), body: ls.slice(blank + 1) }; };
  const relockedBoth = (from, to) => [kept.split('\n')[0], ` ${parts(from).head[0]}`, `-${parts(from).head[1]}`, `+${parts(to).head[1]}`, ' ',
    ...parts(from).body.map((l) => `-${l}`), ...parts(to).body.map((l) => `+${l}`), kept.split('\n').at(-1)].join('\n');
  t('DS-1528 a key under a passphrase in no commit, rotated for a committed one, either way, is a leak',
    [bash('git diff', relockedBoth(gone, kept)), bash('git diff', relockedBoth(kept, gone)), bash('cat k.pem', kept)], [false, false, true]);
  // A key line that ends in `+`, printed by a diff: the next line's own `+` and that line are the key's text
  // too, but no copy of the key holds them together. Keys are drawn until one has such a line.
  const plusBody = Array.from({ length: 200 }, () => bodyOf(pemOf(rsaKey(), 'pkcs1'))).find((b) => b.split('\n').slice(0, -1).some((l) => l.endsWith('+')));
  commit(main, 'tests/plus.mjs', source(plusBody));
  git(main, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  t('DS-1528 a committed key with a line ending in + is committed printed by a diff, plain or in colour',
    [(l) => `+${l}`, (l) => `\x1b[32m+\x1b[m\x1b[32m${l}\x1b[m`].map((f) => bash('git diff', printedAs(plusBody, f))), [true, true]);
  t('DS-1528 the lookup takes nothing printed after a key with no END line',
    keyMaterialIn(`${open(edPem)}\n${PATH} ${'aLongerIdentifier1ThanSixteen'}`).material.some((m) => /Worker|Health|Identifier/.test(m)), false);

  // A key that leaked to the worker, which then committed it: no proof that it is the repo's own.
  process.env.GIT_COMMITTER_DATE = SINCE;
  commit(wt, 'tests/b.mjs', `const KEY = '${LEAK}';\n`);
  process.env.GIT_COMMITTER_DATE = process.env.GIT_AUTHOR_DATE;
  const printed2 = () => [bash('printenv', `KEY=${LEAK}`), scan('Read', { file_path: join(wt, 'tests', 'b.mjs') }, `1→const KEY = '${LEAK}';`)];
  t('DS-1191 a key printenv showed a worker that then committed it is unchecked, read back from its commit or not', printed2(), ['unchecked', 'unchecked']);
  t('DS-1191 and its ask never says it was not leaked', [asks.at(-2), asks.at(-1)].map((x) => x.includes('not leaked to the worker')), [false, false]);
  git(main, 'update-ref', 'refs/remotes/origin/fix/x', 'refs/heads/fix/x');
  t('DS-1191 nor is it settled once its branch is pushed, the worktree standing or gone', [...printed2(), bash('printenv', `KEY=${LEAK}`, { root: join(state, 'gone') })], ['unchecked', 'unchecked', 'unchecked']);
  // Round 5 of the review: a leak beside a key that is not settled. `stamp` dates a call's lines.
  const stamp = (h, text) => text.trim().split('\n').map((l) => line({ ...JSON.parse(l), timestamp: `2026-12-02T0${h}:00:00.000Z` })).join('');
  const REAL = fake('k3J4h5', 'G6f7D8', 's9A0q1');
  const leakCall = stamp(1, call('Bash', { command: 'printenv' }, `KEY=${REAL}`, 'p1')), openCall = stamp(2, call('Bash', { command: 'grep -rn KEY tests' }, `tests/b.mjs:1:const KEY = '${LEAK}';`, 'g1'));
  const rowOf = (text) => { verdict(text, { root: wt, repo: main }); return JSON.parse(readFileSync(exposureLog(state), 'utf8').trim().split('\n').at(-1)); };
  t('DS-1191 a key in no commit, beside one only the worker\'s own commit holds, is recorded as leaked at its own time, the other as unchecked, in either order',
    [leakCall + openCall, openCall + leakCall].map(rowOf).map((r) => [r.leaked, r.times, r.committed, /grep/.test(r.unchecked), /printenv/.test(r.unchecked), keysOf(r), keysOf({ ...r, committed: true })]),
    Array(2).fill([['2026-12-02T01:00:00.000Z'], ['2026-12-02T02:00:00.000Z'], false, true, false, { leaked: ['2026-12-02T01:00:00.000Z'], open: ['2026-12-02T02:00:00.000Z'] }, { leaked: ['2026-12-02T01:00:00.000Z'], open: [] }]));
  t('DS-1191 in one output a leaked key is a leak whatever is beside it: one only a later commit holds, or a PEM block that is no key',
    [bash('cat x y', `KEY=${REAL}\nKEY=${LEAK}`), bash('cat x y', `KEY=${REAL}\n${pem(Array(5).fill('someIdentifierOfNoCommit').join('\n'))}`)], [false, false]);
  t('DS-1191 a leaked key in a message whose content is its text alone is a leak beside a committed one',
    verdict(call('Bash', { command: 'grep -rn KEY tests' }, grepped) + line({ type: 'user', message: { role: 'user', content: `use ${REAL}` } }), { root: wt, repo: main }), false);
  t('DS-1191 a committed key in a log that does not say when its session began is unchecked', bash('grep -rn KEY tests', grepped, { began: null }), 'unchecked');
  t('DS-1191 no exposure line holds more of a key than its prefix', [FIXTURE, OLD, LEAK, REAL, keyBody.split('\n')[1]].some((k) => readFileSync(exposureLog(state), 'utf8').includes(k.slice(3, 12))), false);
}

// A string committed in the repo is asked about once, not once per session that read it.
{
  const STRIPE = `sk_test_${['51Hq', '7Wz2', 'Lk'].join('')}${'0'.repeat(15)}`;
  t('DS-2097 AC1 a Stripe test key that ends in 15 zeros is no key, however long the rest is, quoted or before a written newline',
    [STRIPE, `sk_test_${body}${body}${'0'.repeat(15)}`, `KEY: "${STRIPE}"`, `KEY=${STRIPE}\\nPORT=3000`].map(keyPrefixesIn), Array(4).fill([]));
  t('DS-2097 AC1 a key with fewer zeros at its end, or followed by more than its body, is still one',
    [`sk_live_${body}${'0'.repeat(6)}`, `sk_live_${body}:${'0'.repeat(15)}`, `sk_live_${body}-${'0'.repeat(15)}`].map(keyPrefixesIn), Array(3).fill(['sk_live_']));
  const svix = [['MfKQ9r8GKYqr', 'TwjUPD8ILPZIo2LaLaSw'], ['5WbX5kEWLlfz', 'sGNjH64I8lOOqUB6e8FH'], ['plJ3nmyCDGBK', 'InavdOK15jsl']].map((p) => `whsec_${p.join('')}`);
  t('DS-2097 AC2 the example secrets in Svix\'s documentation are no key; one that only starts as they do is',
    [...svix, `${svix[0]}/Je4ZJEGP1QFb`, `new Webhook("${svix[0]}");`, `${svix[0]}x7`].map(keyPrefixesIn), [[], [], [], [], [], ['whsec_']]);

  const top = scratch('key-scan-once-'), main = join(top, 'main');
  const git = (...a) => execFileSync('git', ['-C', main, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'pipe' });
  const commit = (file, text) => { writeFileSync(join(main, file), text); git('add', '.'); git('commit', '-qm', file); git('update-ref', 'refs/remotes/origin/main', 'HEAD'); };
  const fake = (...p) => `sk-${['Z8x7C6', ...p].join('')}`;
  const [ONE, TWO, LEAK] = [fake('v5B4n3', 'M2a1S9', 'd8F7g6'), fake('h5J4k3', 'L2q1W9', 'e8R7t6'), fake('y5U4i3', 'O2p1A9', 's8D7f6')];
  mkdirSync(main);
  git('init', '-q');
  commit('one.txt', `KEY=${ONE}\n`);
  commit('two.txt', `KEY=${TWO}\n`);
  commit('k.pem', `${pem(bigBody)}\n`);
  let n = 0;
  // A worker's session that ran each of `calls`, [command, output]: what its scan returned, asked, said and logged.
  const session = (stateDir, ...calls) => {
    const key = `CC-${++n}`, path = join(stateDir, `${key}.log`), asked = [], said = [];
    const rows = () => (existsSync(exposureLog(stateDir)) ? readFileSync(exposureLog(stateDir), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
    const before = rows().length;
    writeFileSync(path, init(key, main) + calls.map(([command, text], i) => call('Bash', { command }, text, `c${i}`)).join(''));
    const got = scanSession({ stateDir, key, session: key, log: path, repo: main, ask: (text) => { asked.push(text); return { id: n }; }, say: (text) => said.push(text) });
    return { got, asked, said, rows: rows().slice(before) };
  };
  const own = () => scratch('key-scan-once-state-');
  const quiet = own();
  t('DS-2097 AC1 AC2 a session that read either raises no ask and logs no exposure',
    [[STRIPE], svix].map((k) => { const s = session(quiet, ['cat ci.yml', k.join('\n')]); return [s.got, s.asked.length, s.rows.length]; }), Array(2).fill([null, 0, 0]));

  const s = own();
  const first = session(s, ['cat one.txt', `KEY=${ONE}`]);
  t('DS-2097 AC4 a committed key never asked about is one ask, which says it is committed', [first.asked.length, first.asked[0]?.includes('It is committed in the repo, not leaked to the worker')], [1, true]);
  const second = session(s, ['grep -rn KEY .', `one.txt:1:KEY=${ONE}`]);
  t('DS-2097 AC3 another session that read it raises no ask, and the match is logged, with no ask on its line',
    [second.got, second.asked.length, second.said.length, /already asked about.*"sk-"/.test(second.said[0] ?? ''), second.rows.map((r) => [r.session, r.prefixes, r.committed, r.asked_before, 'ask' in r])],
    [null, 0, 1, true, [['CC-4', ['sk-'], true, true, false]]]);
  const other = session(s, ['cat one.txt', `KEY=${ONE}`], ['grep -rn KEY .', `two.txt:1:KEY=${TWO}`]);
  t('DS-2097 AC4 a different committed key of the same kind is still asked about, naming only where it was printed',
    [other.asked.length, other.asked[0]?.split('the output of Bash').length - 1, other.said.length], [1, 1, 1]);
  t('DS-2097 AC3 and is then known too', session(s, ['cat *.txt', `KEY=${ONE}\nKEY=${TWO}`]).asked.length, 0);
  const leak = [session(s, ['printenv', `KEY=${LEAK}`]), session(s, ['printenv', `KEY=${LEAK}`]), session(s, ['cat one.txt; printenv', `KEY=${ONE}\nKEY=${LEAK}`])];
  t('DS-2097 AC5 a key not in the repo is asked about in every session, alone or printed beside a known committed one',
    leak.map((l) => [l.asked.length, l.asked[0]?.includes('Rotate it, then find how it reached the worker'), l.rows[0]?.committed]), Array(3).fill([1, true, false]));
  t('DS-2097 AC3 a committed private key is asked about once, however the next session printed it',
    [pem(bigBody), pem(bigBody).split('\n').map((l) => `k.pem:${l}`).join('\n'), JSON.stringify(pem(bigBody))].map((p) => session(s, ['cat k.pem', p]).asked.length), [1, 0, 0]);
  const repoState = own(), batch = (...p) => { const d = join(repoState, 'batches', ...p); mkdirSync(d, { recursive: true }); return d; };
  const [epic, nextEpic, done] = [batch('EP-1'), batch('EP-2'), batch('.done', 'EP-0')];
  t('DS-2097 AC3 a key asked about by one batch of the repo, archived since or not, is known to its others and to the standing one',
    [[epic, ONE], [nextEpic, ONE], [repoState, ONE], [done, TWO], [nextEpic, TWO]].map(([d, k]) => session(d, ['cat one.txt', `KEY=${k}`]).asked.length), [1, 0, 0, 1, 0]);
  // An ask from before lines held marks: its line, and its session's log as `file` in `logs/`, read as far as ONE,
  // TWO having come after that. -> how many asks a session that prints each of `keys` raises, and that line's marks
  const older = (file, ...keys) => {
    const d = own(), [key, id] = ['CC-old', 'old1'];
    const read = init(id, main) + call('Bash', { command: 'cat one.txt' }, `KEY=${ONE}`), text = read + call('Bash', { command: 'cat two.txt' }, `KEY=${TWO}`, 'c9');
    mkdirSync(join(d, 'logs'));
    if (file) writeFileSync(join(d, 'logs', file), file.endsWith('.gz') ? gzipSync(text) : text);
    writeFileSync(keyScanPath(d), JSON.stringify({ [id]: { key, bytes: Buffer.byteLength(read), prefixes: ['sk-'] } }));
    addExposure(d, { at: BEGAN, key, session: id, prefixes: ['sk-'], committed: true, times: [BEGAN], ask: 1 });
    const counts = keys.map((k) => session(d, ['cat it', `KEY=${k}`]).asked.length);
    return [counts, JSON.parse(readFileSync(exposureLog(d), 'utf8').split('\n')[0]).marks?.length];
  };
  t('DS-2097 AC3 a key asked about before lines held marks is known by its session\'s log, set aside since or not; one that log printed after it was read is not',
    [older('CC-old.log', ONE, TWO), older('CC-old.log.round1.gz', ONE, TWO)], Array(2).fill([[0, 1], 1]));
  t('DS-2097 AC3 with that log gone, or another session\'s, it is asked about once more', [older(null, ONE, ONE), older('CC-other.log', ONE, ONE)], Array(2).fill([[1, 0], 0]));
  let threw = false;
  const failing = own(), failLog = join(failing, 'CC-0.log');
  writeFileSync(failLog, init('CC-0', main) + call('Bash', { command: 'cat one.txt' }, `KEY=${ONE}`));
  try { scanSession({ stateDir: failing, key: 'CC-0', session: 'CC-0', log: failLog, repo: main, ask: () => { throw new Error('locked'); } }); } catch { threw = true; }
  t('DS-2097 AC4 an ask that could not be raised does not count as asked', [threw, session(failing, ['cat one.txt', `KEY=${ONE}`]).asked.length], [true, 1]);
  const written = [readFileSync(exposureLog(s), 'utf8'), readFileSync(keyScanPath(s), 'utf8'), ...[first, second, other, ...leak].flatMap((r) => [...r.asked, ...r.said])].join('\n');
  t('DS-2097 AC6 no ask or log line holds any of a matched value', [ONE, TWO, LEAK, bodyLines[1]].some((k) => written.includes(k.slice(3, 12))), false);
}

console.log(`key-scan: ${fails ? `${fails} failed` : 'all passed'}`);
process.exit(fails ? 1 : 0);
