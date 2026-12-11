// suite: key-scan (a key in a finished worker's transcript is one security ask naming the session and the key's prefix)
// layer: L2
// covers: desk/bin/pass/key-scan.mjs desk/bin/env-secrets.mjs
// DS-1431: a PEM block with no key material in it (a committed CI placeholder) is no key, and a key read
// from a file committed in the repo at that content says so.
// DS-1144 AC6: the pass reads a finished worker's stream-json log once, and a key in it is one security
// ask naming the session, the ticket and each key's prefix only. Scratch state directory only.
import { writeFileSync, appendFileSync, readFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { keyPrefixesIn } from '../desk/bin/env-secrets.mjs';
import { scanSession, transcriptKeys, transcriptSources, callLabel, keyScanPath, committedFile, fileRead } from '../desk/bin/pass/key-scan.mjs';
import { rsaKey, ecKey, edKey, pemOf, opensshPem } from './lib/private_keys.mjs';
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
  // Every other prefix the scanner knows, with a generated key's body after it.
  ...['whsec_', 'xoxb-', 'xoxp-', 'xoxa-', 'xoxe-', 'xapp-', 'ASIA', 'AIza', 'github_pat_', 'glpat-', 'npm_', 'hf_', 'shpat_',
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
  transcriptSources(readFileSync(later, 'utf8')), [{ prefixes: ['whsec_'], source: 'the output of a tool call (toolu_9) from an earlier part of the log' }]);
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

// DS-1431 AC3: a key read from a file tracked in git at that content is committed in the repo, not leaked.
const repo = join(state, 'repo');
mkdirSync(join(repo, 'config'), { recursive: true });
const g = (...a) => execFileSync('git', ['-C', repo, ...a], { stdio: 'pipe' });
g('init', '-q');
writeFileSync(join(repo, 'config', 'deploy.pem'), `${pem(bigBody)}\n`);
writeFileSync(join(repo, 'changed.pem'), `${pem(bigBody)}\n`);
g('add', '.');
g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'keys');
appendFileSync(join(repo, 'changed.pem'), 'edited\n');
writeFileSync(join(repo, 'untracked.pem'), `${pem(bigBody)}\n`);
const tracked = join(repo, 'config', 'deploy.pem');
t('DS-1431 AC3 committedFile: tracked at the same content, changed since, untracked, gone',
  [committedFile(tracked), committedFile(join(repo, 'changed.pem')), committedFile(join(repo, 'untracked.pem')), committedFile(join(repo, 'none.pem'))],
  [true, false, false, false]);
const readsCommitted = join(state, 'AA-72.log');
writeFileSync(readsCommitted, toolUse('toolu_r1', 'Read', { file_path: tracked }) + resultOf('toolu_r1', readFileSync(tracked, 'utf8')));
const committed = scanSession({ stateDir: state, key: 'AA-72', session: 'rd1', log: readsCommitted, ask });
t('DS-1431 AC3 a key read from a committed file says it is committed in the repo, not leaked to the worker',
  [committed?.prefixes, asks.at(-1)?.includes('committed in the repo, not leaked to the worker'),
    asks.at(-1)?.includes('a file committed in the repo at this content'), asks.at(-1)?.includes('Rotate it, then find how it reached the worker')],
  [['private key'], true, true, false]);
const readsChanged = join(state, 'AA-73.log');
writeFileSync(readsChanged, toolUse('toolu_r2', 'Read', { file_path: join(repo, 'changed.pem') }) + resultOf('toolu_r2', readFileSync(join(repo, 'changed.pem'), 'utf8'))
  + toolUse('toolu_r3', 'Read', { file_path: tracked }) + resultOf('toolu_r3', readFileSync(tracked, 'utf8')));
scanSession({ stateDir: state, key: 'AA-73', session: 'rd2', log: readsChanged, ask });
t('DS-1431 AC3 a key also read from a file changed since its commit is asked as a leak, the committed file named as such',
  [asks.at(-1)?.includes('Rotate it, then find how it reached the worker'), asks.at(-1)?.split('committed in the repo at this content').length - 1],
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
  ['Read line numbers', bodyLines.map((l, i) => `     ${i + 2}→${l}`).join('\n')],
  ['quoted source lines', bodyLines.map((l) => `  "${l}\\n" +`).join('\n')],
  ['a double-escaped \\n', bodyLines.join('\\\\n')],
  ['gh run view --log', bodyLines.map((l, i) => `build\tRun step\t2026-12-11T10:00:${String(i).padStart(2, '0')}.1234567Z ${l}`).join('\n')],
  ['docker logs -t', bodyLines.map((l) => `2026-12-11T10:00:00.123456789Z ${l}`).join('\n')],
  ['a // comment', bodyLines.map((l) => `// ${l}`).join('\n')],
  ['a line number and a space', bodyLines.map((l, i) => `${String(i + 2).padStart(6)} ${l}`).join('\n')],
];
for (const [name, b] of shapes) t(`DS-1431 AC2 a PEM body printed as ${name} gives private key`, keyPrefixesIn(pem(b)), ['private key']);
// DS-1528 review: a diff whose BEGIN and END lines are unchanged context, and whose body swaps a `-`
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
// DS-1528 review: the same swap printed by a Read of the .patch, `cat -n`, `grep -n` or a log still names it.
const printings = [
  ['Read line numbers', (l, i) => `${String(i + 1).padStart(6)}→${l}`],
  ['cat -n', (l, i) => `${String(i + 1).padStart(6)}\t${l}`],
  ['grep -n', (l, i) => `x.patch:${i + 1}:${l}`],
  ['grep -n on one file', (l, i) => `${i + 1}:${l}`],
  ['grep -n on a path holding dash, digits, dash', (l, i) => `DS-1528-fix.patch:${i + 1}:${l}`],
  ['grep -n on a path holding a space', (l, i) => `my dir/x.patch:${i + 1}:${l}`],
  ['grep -n -C, context lines with dashes', (l, i) => `DS-1528-fix.patch${l[0] === '+' || l[0] === '-' ? ':' : '-'}${i + 1}${l[0] === '+' || l[0] === '-' ? ':' : '-'}${l}`],
  ['docker logs -t', (l) => `2026-12-11T10:00:00.123456789Z ${l}`],
];
const swapKey = pemOf(rsaKey(), 'pkcs1');
for (const [name, f] of printings) {
  for (const [from, to] of [['-', '+'], ['+', '-']]) {
    t(`DS-1528 a diff swapping a whole key ${from === '-' ? 'in for' : 'out for'} a placeholder printed as ${name} gives private key`,
      keyPrefixesIn(swapDiff(swapKey, from, to).split('\n').map(f).join('\n')), ['private key']);
  }
}
// DS-1528 review: a passphrase-encrypted PKCS#1 or SEC1 key swapped in for a multi-line placeholder.
const swapLocked = (p) => {
  const ls = p.trim().split('\n');
  return [` ${ls[0]}`, '-CI_PLACEHOLDER', '-CI_PLACEHOLDER_TWO', ...ls.slice(1, -1).map((l) => `+${l}`), ` ${ls.at(-1)}`].join('\n');
};
t('DS-1528 a diff swapping a passphrase-encrypted PKCS1 or SEC1 key in for a multi-line placeholder gives private key',
  [pemOf(rsaKey(), 'pkcs1', locked), pemOf(ecKey(), 'sec1', locked)].map((p) => keyPrefixesIn(swapLocked(p))), [['private key'], ['private key']]);
t('DS-1528 a diff swapping one placeholder for another gives nothing',
  keyPrefixesIn(pem(['-OLD_PLACEHOLDER', '+NEW_PLACEHOLDER'].join('\n'))), []);
t('DS-1431 AC1 a placeholder body printed as grep -n or quoted still gives nothing',
  [keyPrefixesIn(pem('k.pem:2:CI_PLACEHOLDER')), keyPrefixesIn(pem('"CI_PLACEHOLDER\\n" +'))], [[], []]);

// DS-1431 review: committedFile only reads: a clean filter the worker's repo config sets never runs.
const evil = join(state, 'evil');
mkdirSync(evil, { recursive: true });
const ge = (...a) => execFileSync('git', ['-C', evil, ...a], { stdio: 'pipe' });
ge('init', '-q');
writeFileSync(join(evil, 'k.pem'), `${pem(bigBody)}\n`);
ge('add', 'k.pem');
ge('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'k');
writeFileSync(join(evil, '.gitattributes'), '* filter=x diff=x\n');
ge('config', 'filter.x.clean', `touch ${join(state, 'PWNED')}; cat`);
ge('config', 'diff.x.textconv', `touch ${join(state, 'PWNED')}; cat`);
ge('config', 'core.fsmonitor', `touch ${join(state, 'PWNED')}`);
let pwned = true;
try { readFileSync(join(state, 'PWNED')); } catch { pwned = false; }
t('DS-1431 committedFile runs none of a repo\'s filter, textconv or fsmonitor commands',
  [committedFile(join(evil, 'k.pem'), ['private key']), (() => { try { readFileSync(join(state, 'PWNED')); return true; } catch { return false; } })(), pwned],
  [true, false, false]);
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
t('DS-1431 committedFile starts no lazy fetch, so a promisor remote\'s uploadpack never runs',
  [committedFile(join(lazy, 'k.pem'), ['private key']), (() => { try { readFileSync(join(state, 'PWNED_LAZY')); return true; } catch { return false; } })()],
  [false, false]);
// A file committed without the key, the key read from it, then the file put back: not committed.
writeFileSync(join(repo, 'restored.pem'), 'no key here\n');
g('add', 'restored.pem');
g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'restored');
t('DS-1431 AC3 a committed file whose HEAD copy lacks the key read is not committed',
  [committedFile(join(repo, 'restored.pem'), ['private key']), committedFile(tracked, ['private key'])], [false, true]);

// DS-1431 review: two files read under one shown label are each judged; one leaked is not committed.
const longA = join(repo, 'UntrackedKeysFolder00001');
const longB = join(repo, 'CommittedKeysFolder00002');
mkdirSync(longA, { recursive: true });
mkdirSync(longB, { recursive: true });
writeFileSync(join(longA, 'k.pem'), `${pem(bigBody)}\n`);
writeFileSync(join(longB, 'k.pem'), `${pem(bigBody)}\n`);
g('add', 'CommittedKeysFolder00002');
g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'b');
const sameLabel = join(state, 'AA-74.log');
writeFileSync(sameLabel, toolUse('toolu_a', 'Read', { file_path: join(longA, 'k.pem') }) + resultOf('toolu_a', readFileSync(join(longA, 'k.pem'), 'utf8'))
  + toolUse('toolu_b', 'Read', { file_path: join(longB, 'k.pem') }) + resultOf('toolu_b', readFileSync(join(longB, 'k.pem'), 'utf8'))
  + toolUse('toolu_c', 'Read', { file_path: join(longB, 'k.pem') }) + resultOf('toolu_c', 'nothing'));
const labelled = transcriptSources(readFileSync(sameLabel, 'utf8'));
t('DS-1431 files read under one label are kept apart, each with its own keys',
  [labelled.length, labelled[0]?.files?.map((f) => f.file)], [1, [join(longA, 'k.pem'), join(longB, 'k.pem')]]);
scanSession({ stateDir: state, key: 'AA-74', session: 'rd3', log: sameLabel, ask });
t('DS-1431 AC3 a label shared by an untracked key and a committed one is asked as a leak',
  [asks.at(-1)?.includes('Rotate it, then find how it reached the worker'), asks.at(-1)?.includes('committed in the repo at this content')], [true, false]);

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
const leakedRead = pem(bigBody);
t('DS-1431 AC3 a file put back after a different key of the same kind was read from it is not committed',
  [committedFile(swapped, ['private key'], leakedRead), committedFile(swapped, ['private key'], readFileSync(swapped, 'utf8'))], [false, true]);
const swapLog = join(state, 'AA-75.log');
writeFileSync(swapLog, toolUse('toolu_s', 'Read', { file_path: swapped }) + resultOf('toolu_s', leakedRead));
scanSession({ stateDir: state, key: 'AA-75', session: 'rd4', log: swapLog, ask });
t('DS-1431 AC3 that read is asked as a leak, and the ask holds none of the key',
  [asks.at(-1)?.includes('Rotate it, then find how it reached the worker'), asks.at(-1)?.includes('committed in the repo at this content'),
    [bodyLines[1].slice(0, 16), otherBody.split('\n')[1].slice(0, 16)].some((b) => asks.at(-1)?.includes(b)),
    readFileSync(keyScanPath(state), 'utf8').includes(bodyLines[1].slice(0, 16))], [true, false, false, false]);

// AC3: a Bash command that prints one file is a file read too.
t('DS-1431 AC3 fileRead takes one plain read of one file, and nothing else',
  [fileRead('Bash', { command: `cat ${tracked}` }), fileRead('Bash', { command: 'head -n 40 config/deploy.pem' }, repo),
    fileRead('Bash', { command: "sed -n '1,9p' config/deploy.pem" }, repo), fileRead('Bash', { command: 'tail -20 /a/k.pem' }),
    fileRead('Bash', { command: 'cat config/deploy.pem' }), fileRead('Bash', { command: 'cat /a /b' }), fileRead('Bash', { command: 'cat /a | head' }),
    fileRead('Bash', { command: 'cat $HOME/k' }), fileRead('Bash', { command: 'cd x && cat k' }), fileRead('Bash', { command: 'grep -r KEY /a' }),
    fileRead('Bash', { command: 'toString /a' })],
  [tracked, tracked, tracked, '/a/k.pem', null, null, null, null, null, null, null]);
const bashReads = join(state, 'AA-76.log');
writeFileSync(bashReads, line({ type: 'system', subtype: 'init', session_id: 'sh1', cwd: repo })
  + toolUse('toolu_h1', 'Bash', { command: 'cat config/deploy.pem' }) + resultOf('toolu_h1', readFileSync(tracked, 'utf8')));
scanSession({ stateDir: state, key: 'AA-76', session: 'sh1', log: bashReads, ask });
t('DS-1431 AC3 a committed key printed by cat (a path relative to the session\'s cwd) says it is committed',
  [asks.at(-1)?.includes('committed in the repo, not leaked to the worker'), asks.at(-1)?.includes('Bash `cat …`, a file committed in the repo at this content')],
  [true, true]);

// AC3: every file read is checked, however many.
const many = join(state, 'AA-77.log');
mkdirSync(join(repo, 'many'), { recursive: true });
for (let i = 0; i < 25; i++) writeFileSync(join(repo, 'many', `k${i}.pem`), `${pem(bigBody)}\n`);
g('add', 'many');
g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'many');
writeFileSync(many, Array.from({ length: 25 }, (_, i) => toolUse(`toolu_m${i}`, 'Read', { file_path: join(repo, 'many', `k${i}.pem`) })
  + resultOf(`toolu_m${i}`, readFileSync(join(repo, 'many', `k${i}.pem`), 'utf8'))).join(''));
const all = scanSession({ stateDir: state, key: 'AA-77', session: 'rd5', log: many, ask });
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
  [committedFile(tokFile, ['glpat-'], `     1→GITLAB_TOKEN=${leakedTok}`), committedFile(tokFile, ['glpat-'], `     1→GITLAB_TOKEN=${fixtureTok}`)],
  [false, true]);
const tokLog = join(state, 'AA-78.log');
writeFileSync(tokLog, toolUse('toolu_t', 'Read', { file_path: tokFile }) + resultOf('toolu_t', `     1→GITLAB_TOKEN=${leakedTok}`));
scanSession({ stateDir: state, key: 'AA-78', session: 'rd6', log: tokLog, ask });
t('DS-1431 AC3 that read is asked as a leak, holding none of either token',
  [asks.at(-1)?.includes('Rotate it, then find how it reached the worker'), asks.at(-1)?.includes('committed in the repo at this content'),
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

console.log(`key-scan: ${fails ? `${fails} failed` : 'all passed'}`);
process.exit(fails ? 1 : 0);
