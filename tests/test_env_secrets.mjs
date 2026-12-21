// suite: env-secrets (a worktree's env files and a worker's test runs hold no key)
// layer: L2
// covers: desk/bin/env-secrets.mjs desk/bin/copy-env.sh
// covers: desk/bin/with-lock.sh desk/bin/desk-lines.mjs desk/bin/baseline.mjs
// DS-1179: copy-env.sh copies each §4 Env files entry without its key variables and keeps every other
// setting; with-lock.sh runs a worker's command with no key variable in its environment; desk-env lines
// refuses a worker an env file. Scratch HOME, repo, worktree and lock directory only.
import { mkdirSync, readdirSync, readFileSync, writeFileSync, statSync, lstatSync, symlinkSync, linkSync, chmodSync, rmSync, unlinkSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';
import { ROWS } from '../desk/bin/config-schema.mjs';
import { isSecret, stripEnvText, secretEnvNames, PLACEHOLDER_PREFIXES } from '../desk/bin/env-secrets.mjs';
import { readRefusal } from '../desk/bin/desk-lines.mjs';
import { edKey, pemOf } from './lib/private_keys.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(root, 'desk', 'bin');

// ---- which variables are keys ----------------------------------------------------------------------
const keys = [['PATRICK_AI_GATEWAY_API_KEY', 'x'], ['SLACK_BOT_TOKEN', 'x'], ['AWS_SECRET_ACCESS_KEY', 'x'], ['CLERK_SECRET_KEY', 'sk_test_1'],
  ['DB_PASSWORD', 'x'], ['JWT_SECRET', 'x'], ['ANY', 'sk-abc'], ['ANY2', 'sk_live_1'], ['ANY3', 'xoxb-1'], ['AWS_ACCESS_KEY_ID', 'AKIAXYZ'], ['Q', '"sk-quoted"'],
  ['API-KEY', 'x'], ['STRIPE_WEBHOOK', 'whsec_1'], ['STRIPE_R', 'rk_live_1'], ['SLACK_WEBHOOK_URL', 'https://hooks.slack.com/services/T/B/x'],
  ['DISCORD_HOOK', 'https://discord.com/api/webhooks/1/x'], ['AWS_ACCESS_KEY_ID2', 'ASIAXYZ'], ['GH', 'ghp_1'], ['GOOGLE_API', 'AIzaX'],
  ['SLACK_USER', 'xoxp-1'], ['DESK_STRIPE', 'sk_live_1'], ['NEXT_PUBLIC_OOPS', 'sk_live_1'],
  ['AWS_BEARER_TOKEN_BEDROCK', 'abc'], ['AWS_ACCESS_KEY_ID', 'xyz'], ['NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY', 'eyJhbGci'], ['VITE_ADMIN_TOKEN', 'abc'],
  ['SMTP_PASS', 'hunter2'], ['DB_PWD', 'x'], ['SENDGRID_APIKEY', 'x'], ['GCP_CREDENTIALS', 'x'], ['SIGNING_PASSPHRASE', 'x'],
  ['GOOGLE_SA', '{"type": "service_account", "project_id": "p"}'], ['CERT', '"-----BEGIN RSA PRIVATE KEY-----\\nMII"'],
  ['GOOGLE_SA2', '"{\\"type\\": \\"service_account\\", \\"project_id\\": \\"p\\"}"'],
  ['SMTP_PASS', 'pk.hunter2'], ['DB_PASSWORD', 'pk_live_1'], ['DESK_PEM', '-----BEGIN PRIVATE KEY-----']];
const settings = [['DATABASE_URL', 'postgres://localhost/db'], ['LOG_LEVEL', 'debug'], ['PORT', '3000'], ['DESK_EXIT_KEY', 'DS-1'], ['KEYBOARD', 'us'], ['TOKENS_PER_MIN', '5'],
  ['NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY', 'pk_test_1'], ['VITE_POSTHOG_KEY', 'phc_1'], ['STRIPE_PUBLISHABLE_KEY', '"pk_live_1"'],
  ['NEXT_PUBLIC_MAPBOX_TOKEN', 'pk.x'], ['PASSENGER_COUNT', '4'], ['NODE_ENV', 'test'], ['PWD', '/tmp'],
  ['NO_PROXY', 'localhost,sk-learn-inference']];
t('AC1 every key variable is a key, by name or value', keys.filter(([k, v]) => !isSecret(k, v)), []);
t('AC4 no non-secret setting is a key, nor desk\'s own DESK_* variables', settings.filter(([k, v]) => isSecret(k, v)), []);

const fixture = [
  '# AI Gateway', 'export PATRICK_AI_GATEWAY_API_KEY=pk-live-1', 'SLACK_BOT_TOKEN = "xoxb-123"', 'LOG_LEVEL=debug',
  'PRIVATE_KEY="-----BEGIN KEY-----', 'abc', '-----END KEY-----"', 'DATABASE_URL=postgres://localhost/app', '', 'OTHER=sk-abc', 'PORT=3000', '',
].join('\n');
const s = stripEnvText(fixture);
t('AC1 the key lines are left out, a multi-line key whole', s.removed, ['PATRICK_AI_GATEWAY_API_KEY', 'SLACK_BOT_TOKEN', 'PRIVATE_KEY', 'OTHER']);
t('AC1 no key value survives', ['pk-live-1', 'xoxb-123', 'BEGIN KEY', 'abc', 'END KEY', 'sk-abc'].filter((v) => s.text.includes(v)), []);
t('AC4 the settings and comments come through as they are, in order',
  s.text.split('\n').filter((l) => !l.includes('left out by desk')), ['# AI Gateway', 'LOG_LEVEL=debug', 'DATABASE_URL=postgres://localhost/app', '', 'PORT=3000', '']);
t('a comment names each variable left out', s.text.split('\n').filter((l) => l.includes('left out by desk')).length, 4);
t('AC4 a file of settings alone is copied byte for byte', stripEnvText('A=1\nB="two words"\n# c\n').text, 'A=1\nB="two words"\n# c\n');
const multi = stripEnvText([
  'TLS_CERT="', '-----BEGIN PRIVATE KEY-----', 'MII', '-----END PRIVATE KEY-----', '"',
  "GCP_JSON='{", '"type": "service_account",', '"project_id": "p"', "}'", 'NOTE="line one', 'line two"', ''].join('\n'));
t('AC1 a private key or service account on a later line of a multi-line value is a key, under any name',
  [multi.removed, ['MII', 'service_account', 'project_id'].filter((v) => multi.text.includes(v))], [['TLS_CERT', 'GCP_JSON'], []]);
t('AC4 a multi-line setting comes through whole', multi.text.endsWith('NOTE="line one\nline two"\n'), true);
t('AC3 secretEnvNames reads an environment', secretEnvNames({ OPENAI_API_KEY: 'x', HOME: '/h', DESK_EXIT_KEY: 'DS-1', X: 'sk-1', 'BAD-NAME_KEY': 'x' }), ['OPENAI_API_KEY', 'X']);
const runtimeEnv = { OPENAI_API_KEY: 'x', CLAUDE_CODE_OAUTH_TOKEN: 'x', ANTHROPIC_API_KEY: 'x', GH_TOKEN: 'x', NPM_TOKEN: 'x', SLACK_BOT_TOKEN: 'x' };
t('keepRuntime keeps the credentials the worker and an install run on', secretEnvNames(runtimeEnv, { keepRuntime: true }), ['OPENAI_API_KEY', 'SLACK_BOT_TOKEN']);
t('without it every key goes', secretEnvNames(runtimeEnv).length, 6);
const awsEnv = { AWS_SECRET_ACCESS_KEY: 'x', AWS_SESSION_TOKEN: 'x', OPENAI_API_KEY: 'x' };
const bedrockEnv = { ...awsEnv, AWS_BEARER_TOKEN_BEDROCK: 'x', CLAUDE_CODE_USE_BEDROCK: '1' };
t('on Bedrock keepWorker keeps the AWS credentials the worker process signs in with, and only on Bedrock',
  [secretEnvNames(bedrockEnv, { keepWorker: true }), secretEnvNames(awsEnv, { keepWorker: true }).length], [['OPENAI_API_KEY'], 3]);
t('an install (keepRuntime) never keeps the AWS credentials, Bedrock or not',
  secretEnvNames(bedrockEnv, { keepRuntime: true }), ['AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'OPENAI_API_KEY', 'AWS_BEARER_TOKEN_BEDROCK']);
t('keepWorker keeps the runtime credentials too', secretEnvNames(runtimeEnv, { keepWorker: true }), ['OPENAI_API_KEY', 'SLACK_BOT_TOKEN']);
// DS-1144 AC2: a cloud profile or credentials path is a key by name; the worker on Bedrock keeps the AWS ones it signs in with.
const cloudEnv = { AWS_PROFILE: 'prod', AWS_SHARED_CREDENTIALS_FILE: '/h/.aws/credentials', AWS_WEB_IDENTITY_TOKEN_FILE: '/t', CLOUDSDK_CONFIG: '/h/gc', AZURE_CONFIG_DIR: '/h/az', KUBECONFIG: '/h/k', AWS_REGION: 'eu-west-2', DESK_PROFILE: 'x' };
t('DS-1144 AC2 a cloud profile or credentials path is a key; a region and a DESK_ name are not',
  secretEnvNames(cloudEnv), ['AWS_PROFILE', 'AWS_SHARED_CREDENTIALS_FILE', 'AWS_WEB_IDENTITY_TOKEN_FILE', 'CLOUDSDK_CONFIG', 'AZURE_CONFIG_DIR', 'KUBECONFIG']);
t('DS-1144 AC2 on Bedrock the worker keeps the AWS profile it may sign in with, and nothing else of the cloud',
  [secretEnvNames({ ...cloudEnv, CLAUDE_CODE_USE_BEDROCK: '1' }, { keepWorker: true }), secretEnvNames(cloudEnv, { keepWorker: true }).length], [['CLOUDSDK_CONFIG', 'AZURE_CONFIG_DIR', 'KUBECONFIG'], 6]);
t('DS-1144 AC1 a cloud profile in an env file is left out of a worktree copy', stripEnvText('AWS_PROFILE=prod\nAWS_REGION=eu-west-2\n').removed, ['AWS_PROFILE']);
// A development Clerk secret key is the one key a worktree keeps, for desk's signed-in screenshots;
// a live one, one with more on its line, and every other sk_test_ (Stripe's) still go.
const clerk = stripEnvText('CLERK_SECRET_KEY=sk_test_1abc\nexport CLERK_SECRET_KEY="sk_test_2abc"\nNEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_1\n');
t('clerk dev key: a development CLERK_SECRET_KEY is kept, bare or quoted', [clerk.removed, clerk.text],
  [[], 'CLERK_SECRET_KEY=sk_test_1abc\nexport CLERK_SECRET_KEY="sk_test_2abc"\nNEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_1\n']);
t('clerk dev key: a live CLERK_SECRET_KEY is left out', stripEnvText('CLERK_SECRET_KEY=sk_live_1abc\n').removed, ['CLERK_SECRET_KEY']);
t('clerk dev key: a CLERK_SECRET_KEY with more on its line is left out',
  stripEnvText('CLERK_SECRET_KEY=sk_test_1abc sk_live_2abc\nCLERK_SECRET_KEY=sk_test_1abc # note\nCLERK_SECRET_KEY=\n').removed,
  ['CLERK_SECRET_KEY', 'CLERK_SECRET_KEY', 'CLERK_SECRET_KEY']);
t('clerk dev key: every other sk_test_ key is still left out',
  stripEnvText('STRIPE_SECRET_KEY=sk_test_1abc\nOTHER=sk_test_1abc\nCLERK_API_KEY=sk_test_1abc\n').removed, ['STRIPE_SECRET_KEY', 'OTHER', 'CLERK_API_KEY']);
t('clerk dev key: isSecret still names it a key (scans and env clearing are unchanged)', isSecret('CLERK_SECRET_KEY', 'sk_test_1abc'), true);
// DS-1144 AC6: the prefixes free text holds, never more of the key.
{
  const { keyPrefixesIn } = await import('../desk/bin/env-secrets.mjs');
  const body = ['A', 'b3', 'C4', 'd5', 'E6', 'f7', 'G8', 'h9', 'J0', 'k1', 'L2', 'm3'].join('');
  t('DS-1144 AC6 keyPrefixesIn names each key prefix once, a private key and a service account by kind',
    // A service account whose private_key is a whole key (DS-1528: base64 characters alone are none).
    keyPrefixesIn(`Bearer sk-${body} then ghp_${body}${body}, sk-${body}x\n${JSON.stringify({ type: 'service_account', private_key: pemOf(edKey(), 'pkcs8') })}`), ['private key', 'service account', 'sk-', 'ghp_']);
  t('DS-1144 AC6 prose naming a prefix, a short setting or sk-learn holds none', keyPrefixesIn('use sk- keys, sk_test_1, hf_transfer, sk-learn-inference'), []);
  // DS-1739 AC2: an AIza key is exactly 35 URL-safe characters after its prefix, never part of a longer base64 run.
  const a35 = `${body}${body}`.slice(0, 35);
  const b35 = `${a35.slice(0, 33)}-_`;
  t('DS-1739 AC2 AIza and 35 URL-safe characters is a key, alone, labelled or ending a sentence',
    [`AIza${b35}`, `key=AIza${b35}`, `GOOGLE_API_KEY: AIza${b35}.`].map(keyPrefixesIn), [['AIza'], ['AIza'], ['AIza']]);
  t('DS-1739 AC2 AIza followed by more than 35, or by a base64 + / or =, is none',
    [`AIza${b35}x`, `AIza${b35}-`, `AIza${b35}+${body}`, `AIza${b35}/${body}`, `AIza${b35}==`].map(keyPrefixesIn), [[], [], [], [], []]);
  t('DS-1739 AC2 AIza inside a longer base64 run holding + or / is none, however much follows it',
    [`CAQS${body}+AIza${body.slice(0, 8)}+${body}`, `CAQS${body}+AIza${a35}`, `${body}+AIza${a35}==`, `${body}/AIza${a35}`].map(keyPrefixesIn),
    [[], [], [], []]);
  t('DS-1739 AC2 a 35-character body of base64 letters and digits alone is still a key', keyPrefixesIn(`AIza${a35}`), ['AIza']);
  t('DS-1739 AC2 a labelled base64 run holding +AIza is none too', keyPrefixesIn(`sig=CAQS${body}+AIza${a35}`), []);
  // A diff's added line and a path are no base64 run: the key after their `+` or `/` is still seen.
  t('DS-1739 a key on a diff\'s added line, in a path or after a path\'s root is still a key',
    [`+AKIA${body}`, `keys/AKIA${body}`, `+AIza${a35}`, `/AIza${a35}`].map(keyPrefixesIn), [['AKIA'], ['AKIA'], ['AIza'], ['AIza']]);
  t('DS-1739 an AIza body holding - or _ is no base64, so after a path\'s / or a + it is still a key',
    [`config/AIza${b35}`, `${body}+AIza${b35}`].map(keyPrefixesIn), [['AIza'], ['AIza']]);
}
const open = stripEnvText('SITE_NAME="My site\nOPENAI_API_KEY=sk-1\nLOG_LEVEL=debug\n');
t('AC1 a quote never closed swallows no later line: each is judged on its own',
  [open.removed, open.text], [['OPENAI_API_KEY'], 'SITE_NAME="My site\n# OPENAI_API_KEY left out by desk: workers hold no keys\nLOG_LEVEL=debug\n']);
const cont = stripEnvText('X="\nsk_live_1\n"\nY=1\n');
t('AC1 a key prefix on a later line of a multi-line value is a key, under any name',
  [cont.removed, cont.text.includes('sk_live_1')], [['X'], false]);
const late = stripEnvText('NOTE="a\nOPENAI_API_KEY=abc\nB="\n');
t('AC1 a key assignment inside a closed multi-line value leaves the block out',
  [late.removed, late.text.includes('abc')], [['NOTE'], false]);
t('AC4 a multi-line setting with an assignment of a setting inside comes through whole',
  stripEnvText('NOTE="a\nLOG_LEVEL=debug\n"\n').text, 'NOTE="a\nLOG_LEVEL=debug\n"\n');
const commented = stripEnvText('# OPENAI_API_KEY=sk-1\n\n#export SLACK_BOT_TOKEN=x\n\n# old: sk_live_0123456789abcdef\n\n# Asia region, sk-learn\nA=1\n');
t('AC1 a commented-out key, or a key on a comment, is left out; other comments stay',
  [commented.removed, commented.text], [['OPENAI_API_KEY', 'SLACK_BOT_TOKEN'],
    '# OPENAI_API_KEY left out by desk: workers hold no keys\n\n# SLACK_BOT_TOKEN left out by desk: workers hold no keys\n\n# a line left out by desk: workers hold no keys\n\n# Asia region, sk-learn\nA=1\n']);
const commentedPem = stripEnvText('# K="-----BEGIN PRIVATE KEY-----\n# MIIabc\n# -----END PRIVATE KEY-----"\nA=1\n');
t('AC1 a commented-out multi-line key goes whole', [commentedPem.removed, commentedPem.text], [['K'], '# K left out by desk: workers hold no keys\nA=1\n']);
const pem = stripEnvText('GCP_KEY=-----BEGIN PRIVATE KEY-----\nMIIEvQIBADAN\nAbCd==\n-----END PRIVATE KEY-----\n\nMODE=x\n');
t('AC1 the body lines after a key left out go with it, up to the next variable',
  [pem.removed, pem.text], [['GCP_KEY'], '# GCP_KEY left out by desk: workers hold no keys\n\nMODE=x\n']);
const pemComment = stripEnvText('# -----BEGIN PRIVATE KEY-----\nMIIEvQIBADAN\nAbCd==\n-----END PRIVATE KEY-----\nA=1\n');
t('AC1 a private key opened on a comment goes to its END line, body uncommented or not',
  pemComment.text, '# a line left out by desk: workers hold no keys\nA=1\n');
const empties = stripEnvText('OPENAI_API_KEY=sk-1\nCI=\nDEBUG=\n');
t('AC4 empty settings after a key left out come through', empties.text, '# OPENAI_API_KEY left out by desk: workers hold no keys\nCI=\nDEBUG=\n');
t('AC1 a webhook URL on a comment is left out',
  stripEnvText('# https://hooks.slack.com/services/T000/B000/XXXX\nA=1\n').text, '# a line left out by desk: workers hold no keys\nA=1\n');
t('AC1 a webhook URL attached to a label is left out, in a comment or a setting\'s value',
  stripEnvText('# Slack:https://hooks.slack.com/services/T000/B000/XXXX\nHOOK=Slack:https://hooks.slack.com/services/T0/B0/X\nA=1\n').text,
  '# a line left out by desk: workers hold no keys\n# HOOK left out by desk: workers hold no keys\nA=1\n');
t('AC1 a labelled webhook URL is left out when the label holds an emoji',
  stripEnvText('# 🔔Slack:https://hooks.slack.com/services/T000/B000/XXXX\nA=1\n').text, '# a line left out by desk: workers hold no keys\nA=1\n');
t('AC1 a webhook URL or key joined to its label by another character is left out',
  stripEnvText('# Slack-https://hooks.slack.com/services/T000/B000/XXXX\n\n# OPENAI|sk-proj-abcdefghijklmnop\n\n# x_xoxb-123456789012345678\nA=1\n').text,
  '# a line left out by desk: workers hold no keys\n\n# a line left out by desk: workers hold no keys\n\n# a line left out by desk: workers hold no keys\nA=1\n');
const onePad = stripEnvText('GCP_KEY=\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\nMIIEvQIBADANBgkqhkiG9w0BAQEFAAS=\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\nMODE=x\n');
t('AC1 a base64 line with one `=` of padding in a key\'s body goes with it, and so do the lines after it',
  onePad.text, '# GCP_KEY left out by desk: workers hold no keys\nMODE=x\n');
t('AC4 a setting whose value is `=`, or a long empty one, after a key left out comes through',
  stripEnvText('OPENAI_API_KEY=sk-1\nFIELD_SEPARATOR==\nDEFAULTLOCALEPREFERENCE=\n').text,
  '# OPENAI_API_KEY left out by desk: workers hold no keys\nFIELD_SEPARATOR==\nDEFAULTLOCALEPREFERENCE=\n');
t('AC1 a key inside a value under any name is a key',
  [['GIT_CONFIG_VALUE_0', '"Authorization: Bearer ghp_EXAMPLE0123456789"'], ['EXTRA', 'Bearer sk-proj-abcdefghijklmnop1'], ['CONFIG', 'a,sk-proj-abcdefghijklmnop1'],
    ['LLM_HEADERS', '"Authorization: Bearer sk-proj-abcdefghijklmnopqrstu"'], ['PROVIDER', 'openai:sk-proj-abcdefghijklmnopqrstu'],
    ['OPTIONS', '--api-key=sk-proj-abcdefghijklmnopqrstu']]
    .filter(([k, v]) => !isSecret(k, v)), []);
// A provider key's shape, joined at run time: written whole, a fake one reads as a real key to the
// host's secret scanning, which refuses the push.
const fakeKey = (prefix, body) => [prefix, body].join('');
t('AC1 a provider key with a fixed prefix is a key, inside a URL or alone',
  [['SMTP_URL', `smtp://apikey:${fakeKey('SG', '.abcdefghijklmnopqrstuv.ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefg')}@smtp.sendgrid.net:587`],
    ['HUB', fakeKey('hf', '_abcdefghijklmnopqrstuvwxyzABCDEFGH')], ['SHOP', fakeKey('shp', 'at_0123456789abcdef0123456789abcdef')],
    ['NOTION', fakeKey('sec', 'ret_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG')], ['REPLICATE', fakeKey('r8', '_abcdefghijklmnopqrstuvwxyz0123456789AB')],
    ['GROQ', fakeKey('gs', 'k_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOP')], ['SQUARE', fakeKey('sq0', 'atp-abcdefghijklmnopqrstuv')]]
    .filter(([k, v]) => !isSecret(k, v)), []);
t('AC1 an npm auth token line goes',
  stripEnvText(`//registry.npmjs.org/:_authToken=${fakeKey('np', 'm_abcdefghijklmnopqrstuvwxyz0123456789')}\nA=1\n`).text,
  '# a line left out by desk: workers hold no keys\nA=1\n');
t('AC4 a short setting starting with a provider prefix, and a host list with a cluster host, are settings',
  [['HF_HUB_ENABLE', 'hf_transfer'], ['VAULT_MOUNT', 'secret_store'],
    ['NO_PROXY', 'localhost,sk-learn-inference.default.svc.cluster.local'], ['HF_HUB_ENABLE', 'hf_transfer # Enable fast downloads'],
    ['VAULT_MOUNT', 'secret_store  # kv v2 mount']].filter(([k, v]) => isSecret(k, v)), []);
t('AC4 a spaced setting whose value is `=` after a key left out comes through',
  stripEnvText('OPENAI_API_KEY=sk-1\nFS = =\n').text, '# OPENAI_API_KEY left out by desk: workers hold no keys\nFS = =\n');
const lastLine = stripEnvText('GCP_KEY=\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\nAQ==\nMODE=x\n');
t('AC1 a padded last base64 line of one case (`AQ==`) in a key\'s body goes with it',
  lastLine.text, '# GCP_KEY left out by desk: workers hold no keys\nMODE=x\n');
const quiLine = stripEnvText('GCP_KEY=\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\nQUI=\nMODE=x\n');
t('AC1 a one-pad last base64 line of one case (`QUI=`) in a key\'s body goes with it',
  quiLine.text, '# GCP_KEY left out by desk: workers hold no keys\nMODE=x\n');
t('AC1 a one-pad last base64 line of mixed case (`AbCdEfG=`) in a key\'s body goes with it',
  stripEnvText('GCP_KEY=\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\nAbCdEfG=\nMODE=x\n').text, '# GCP_KEY left out by desk: workers hold no keys\nMODE=x\n');
t('AC4 an empty setting of four characters (`URL=`) right after a single-line key comes through',
  stripEnvText('OPENAI_API_KEY=sk-1\nURL=\nMODE=x\n').text, '# OPENAI_API_KEY left out by desk: workers hold no keys\nURL=\nMODE=x\n');
t('AC1 a key with no value on its line, then a single one-pad base64 line of letters, goes whole',
  stripEnvText(`SIGNING_KEY=\n${'AbCdEfGhIjKlMnOpQrStUvWxYzAbCdEfGhIjKlMnOpQ'}=\nMODE=x\n`).text,
  '# SIGNING_KEY left out by desk: workers hold no keys\nMODE=x\n');
t('AC4 after a commented-out key and another comment line, an empty setting (`VERBOSE=`) comes through',
  stripEnvText('# STRIPE_SECRET_KEY=sk_live_old\n# Logging\nVERBOSE=\n').text,
  '# STRIPE_SECRET_KEY left out by desk: workers hold no keys\nVERBOSE=\n');
t('AC1 more provider keys under a name no name rule matches are keys (Notion ntn_, Mapbox sk., Airtable, Doppler, Figma, Grafana, PyPI)',
  [['NOTION_AUTH', fakeKey('nt', 'n_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ')],
    ['MAPBOX', fakeKey('sk', '.eyJ1IjoiZXhhbXBsZSIsImEiOiJja2Zha2UwMDAwMDAwMDAwMDAwMDAwMDAwIn0.AbCdEfGhIjKlMnOpQrStUv')],
    ['AIRTABLE_BASE', fakeKey('pat', `AbCdEfGh012345.${'0123456789abcdef'.repeat(4)}`)],
    ['DOPPLER', fakeKey('dp', '.st.dev.AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd')],
    ['FIGMA', fakeKey('fig', 'd_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789')],
    ['GRAFANA', fakeKey('gl', 'c_eyJvIjoiMTIzNDU2IiwibiI6InN0YWNrLTEyMzQ1Ni1obS1yZWFkIn0=')],
    ['GRAFANA_SA', fakeKey('gl', 'sa_AbCdEfGhIjKlMnOpQrStUvWxYz012345_0a1b2c3d')],
    ['PYPI', fakeKey('py', 'pi-AgEIcHlwaS5vcmcCJGFiY2RlZjAxLTIzNDUtNjc4OS1hYmNkLWVmMDEyMzQ1Njc4OQ')]]
    .filter(([k, v]) => !isSecret(k, v)), []);
t('AC4 short settings that start like those keys are settings',
  [['MODE', 'pattern'], ['MAP_STYLE', 'sk.light'], ['FIGMA_FILE', 'figd_x'], ['DP', 'dp.st.dev']].filter(([k, v]) => isSecret(k, v)), []);
const pemAlone = stripEnvText('GCP_KEY=\n-----BEGIN PRIVATE KEY-----\nMIIEvQIBADAN\nAbCd==\n-----END PRIVATE KEY-----\nMODE=x\n');
t('AC1 a private key whose BEGIN line stands alone in a key\'s body goes to its END line, padded base64 lines too',
  [pemAlone.removed, pemAlone.text], [['GCP_KEY'], '# GCP_KEY left out by desk: workers hold no keys\nMODE=x\n']);
const padded = stripEnvText('GCP_KEY=\nMIIEvQIBADAN\nAbCd==\nMODE=x\n');
t('AC1 a padded base64 line in a key\'s body goes with it, and the next setting comes through',
  padded.text, '# GCP_KEY left out by desk: workers hold no keys\nMODE=x\n');
const sa = stripEnvText("NOTE='x\n\"type\": \"service_account\",\n\"private_key\": \"abc\"\nMODE=x\n");
t('AC1 a service account after an unclosed quote is left out', sa.text.includes('service_account') || sa.text.includes('private_key'), false);
t('the runtime keeps only the Anthropic credentials Claude Code signs in with',
  secretEnvNames({ ANTHROPIC_API_KEY: 'x', ANTHROPIC_ADMIN_API_KEY: 'x', CLAUDE_CODE_OAUTH_TOKEN: 'x' }, { keepWorker: true }), ['ANTHROPIC_ADMIN_API_KEY']);
const crlf = stripEnvText('A=1\r\nOPENAI_API_KEY=sk-1\r\nB=2\r\n');
t('AC1 a CRLF file has its key left out and keeps its line endings',
  [crlf.removed, crlf.text], [['OPENAI_API_KEY'], 'A=1\r\n# OPENAI_API_KEY left out by desk: workers hold no keys\r\nB=2\r\n']);

// ---- DS-1801: a placeholder is kept, a real-looking value is not ----------------------------------------
// Key-shaped values are built here, so no scanner reads one in this file.
const random = 'q7Vd2LxW9rBz4KmT8nHc5PyG3sJf';
const uuid = ['3f8a61c2', '9d04', '4b7e', 'a5c1', '72e09bd4f618'].join('-');
const kept = (value, prefixes) => stripEnvText(`APP_API_KEY=${value}\n`, prefixes).removed.length === 0;
t('DS-1801 AC1 a key-named variable set to a placeholder is kept, as written',
  stripEnvText('APP_API_KEY=dummy\nexport JWT_SECRET="placeholder-secret"\nDB_PASSWORD=\'test_password\'\r\n'),
  { text: 'APP_API_KEY=dummy\nexport JWT_SECRET="placeholder-secret"\nDB_PASSWORD=\'test_password\'\r\n', removed: [] });
t('DS-1801 AC1 in any case, with a number, padded or long',
  ['DUMMY_KEY', 'Placeholder', 'test_key_1', 'dummy0000000000000000000000000000', 'test_1234567890abcdef', 'dummy-secret-of-32-characters-or-more'].filter((v) => !kept(v)), []);
t('DS-1801 AC1 with a comment after it, or of several words',
  ['dummy # not a real key', '"dummy" # set me, see README', 'dummy#note', '"dummy key"', "'placeholder value'", 'dummy key'].filter((v) => !kept(v)), []);
t('DS-1801 AC2 a key set in the comment after a placeholder takes the line out',
  ['dummy # API_KEY=hunter2', 'dummy # OLD_KEY=', 'dummy # was DB_PASSWORD = hunter2', '"dummy" # sk-ant-' + random].filter((v) => kept(v)), []);
t('DS-1801 AC2 a key set after another setting in the comment takes the line out',
  ['dummy # https://example.org/?lang=en&API_KEY=hunter2', 'dummy # a=b;API_KEY=hunter2', 'dummy # a=b,API_KEY=hunter2', 'dummy # a=API_KEY=hunter2',
    'dummy # x-API_KEY=hunter2', '"dummy" # ?mode=x&DB_PASSWORD=hunter2'].filter((v) => kept(v)), []);
// A key of short lower-case words, which only the check a comment on its own line gets (holdsKey) reads as one.
const wordKey = ['sk', 'red', 'blue', 'green'].join('-');
t('DS-1801 AC2 a key after a placeholder takes the line out, whatever quotes the value and the key are in',
  ['', '"', "'", '`'].flatMap((q) => ['', '"', "'", '`'].flatMap((k) => [' # ', '#', ' # was '].map((c) => `${q}dummy${q}${c}${k}${wordKey}${k}`)))
    .concat(`"dummy ${wordKey}"`, `dummy ${wordKey}`, `"dummy""${wordKey}"`, `"dummy\\" # "${wordKey}"`).filter((v) => kept(v)), []);
t('DS-1801 AC1 a quoted word in the comment that is no key leaves the placeholder kept',
  ['"dummy" # "not a real key"', "'dummy' # it's a stub, don't use", '"dummy" # see "README"'].filter((v) => !kept(v)), []);
t('DS-1801 AC2 a private key opened after a placeholder goes to its END line, its body commented out or not',
  ['dummy # ', 'dummy ', '"dummy" # '].flatMap((v) => ['', '# '].map((c) => stripEnvText(`APP_KEY=${v}-----BEGIN PRIVATE KEY-----\n${c}MIIEvQIBADAN\n${c}-----END PRIVATE KEY-----\nMODE=x\n`)))
    .filter((r) => r.removed.join() !== 'APP_KEY' || r.text !== '# APP_KEY left out by desk: workers hold no keys\nMODE=x\n'), []);
t('DS-1801 AC2 a value that starts so and goes on like a generated key is left out',
  [`test_${random}`, `dummy-${random}`, `test_${random.slice(0, 14)}`, `test_${random.slice(0, 7)}-${random.slice(7, 14)}_${random.slice(14, 21)}`, `placeholder-${uuid}`, `dummy:sk-ant-${random}`].filter((v) => kept(v)), []);
t('DS-1801 AC2 so is a real-looking value, a prefix later in it, or anything more on its line',
  [random, 'hunter2-dummy', `sk_test_${random}`, `dummy # ${random}`, `"dummy ${random}"`, '"dummy', ''].filter((v) => kept(v)), []);
t('DS-1801 AC2 a multi-line value that starts with a placeholder is left out',
  stripEnvText('APP_API_KEY="dummy\nmore"\nMODE=x\n').removed, ['APP_API_KEY']);
t('DS-1801 the repo\'s own prefixes stand in place of the default ones, and none keeps no placeholder',
  [kept('changeme', ['changeme']), kept('<your-key>', ['<your']), kept('dummy', ['changeme']), kept('dummy', []), kept('x', ['x'])], [true, true, false, false, false]);

t('DS-1801 the config schema\'s default is the strip\'s own', ROWS.find((e) => e.id === 'env-placeholders').default, PLACEHOLDER_PREFIXES);

// ---- copy-env.sh into a worktree ---------------------------------------------------------------------
const T = scratch('env-secrets-');
const HOME = join(T, 'home'); mkdirSync(HOME, { recursive: true });
const gitcfg = join(T, 'gitconfig'); writeFileSync(gitcfg, '[user]\n\temail = t@example.com\n\tname = t\n');
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('DESK_')));
const base = { ...clean, HOME, GIT_CONFIG_GLOBAL: gitcfg, GIT_CONFIG_NOSYSTEM: '1' };
const repo = join(T, 'repo'), wt = join(T, 'wt');
execFileSync('git', ['init', '-q', '-b', 'main', repo], { env: base });
execFileSync('git', ['-C', repo, 'commit', '-q', '--allow-empty', '-m', 'init'], { env: base });
execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', 'fix/x', wt], { env: base });
const cfg = join(T, 'config.md');
writeFileSync(cfg, `## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | \`acme/widgets\` |\n| Default branch | \`main\` |\n\n## 2. Paths\n| Field | Value |\n|---|---|\n| Primary repo root | \`${repo}\` |\n\n## 4. Toolchain\n| Field | Value |\n|---|---|\n| Env files | \`.env\` \`apps/web/.env.local\` |\n`);
writeFileSync(join(repo, '.env'), fixture);
chmodSync(join(repo, '.env'), 0o600);
mkdirSync(join(repo, 'apps/web'), { recursive: true });
writeFileSync(join(repo, 'apps/web/.env.local'), 'NEXT_PUBLIC_SITE=x\nTHEME=dark\n');
const r = spawnSync('bash', [join(BIN, 'copy-env.sh')], { cwd: wt, env: { ...base, DESK_CONFIG: cfg }, encoding: 'utf8' });
t('copy-env.sh exits 0', [r.status, r.stderr], [0, '']);
const copied = readFileSync(join(wt, '.env'), 'utf8');
t('AC1 the worktree copy holds no key value', ['pk-live-1', 'xoxb-123', 'BEGIN KEY', 'sk-abc'].filter((v) => copied.includes(v)), []);
t('AC4 the worktree copy keeps the settings', ['LOG_LEVEL=debug', 'DATABASE_URL=postgres://localhost/app', 'PORT=3000'].filter((v) => !copied.includes(v)), []);
t('AC1 copy-env.sh names what it left out, never a value', /left out, as keys: PATRICK_AI_GATEWAY_API_KEY SLACK_BOT_TOKEN PRIVATE_KEY OTHER/.test(r.stdout) && !r.stdout.includes('xoxb'), true);
t('AC4 a file of settings alone is copied whole', readFileSync(join(wt, 'apps/web/.env.local'), 'utf8'), 'NEXT_PUBLIC_SITE=x\nTHEME=dark\n');
t('the copy keeps the source file\'s mode', (statSync(join(wt, '.env')).mode & 0o777).toString(8), '600');

// DS-1801: the same copy with placeholders in the primary's file, by the default prefixes and the row's.
{
  const pwt = join(T, 'pwt');
  execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', 'fix/ph', pwt], { env: base });
  const primary = readFileSync(join(repo, '.env'), 'utf8');
  writeFileSync(join(repo, '.env'), `MAPS_API_KEY=dummy-maps\nMAIL_TOKEN=changeme\nPAY_SECRET=${random}\nMODE=x\n`);
  let refused = '';
  const run = (row, ...mode) => {
    const p = join(T, 'ph.md');
    writeFileSync(p, `${readFileSync(cfg, 'utf8')}${row ? `| Env placeholder prefixes | ${row} |\n` : ''}`);
    if (!mode.length) rmSync(join(pwt, '.env'), { force: true });
    const o = spawnSync('bash', [join(BIN, 'copy-env.sh'), ...mode], { cwd: pwt, env: { ...base, DESK_CONFIG: p }, encoding: 'utf8' });
    refused = [...new Set(o.stderr.match(/"[^"]*" is no placeholder prefix/g))].join('\n');
    return { status: o.status, said: (o.stdout.match(/^\[copy-env\] \.env .*$/gm) ?? []).join('\n'), value: `${o.stdout}${o.stderr}`.includes(random),
      env: readFileSync(join(pwt, '.env'), 'utf8').split('\n').filter((l) => l && !l.startsWith('#')) };
  };
  t('DS-1801 AC1/AC2 copy-env.sh keeps a placeholder, and names each key it leaves out without its value', run(''),
    { status: 0, said: '[copy-env] .env (left out, as keys: MAIL_TOKEN PAY_SECRET)', value: false, env: ['MAPS_API_KEY=dummy-maps', 'MODE=x'] });
  t('DS-1801 AC3 --existing keeps it too, and names what an earlier copy left out', run('', '--existing'),
    { status: 0, said: '[copy-env] .env already there (left out, as keys: MAIL_TOKEN PAY_SECRET)', value: false, env: ['MAPS_API_KEY=dummy-maps', 'MODE=x'] });
  t('DS-1801 AC1 §4 Env placeholder prefixes sets them', run('`changeme`').env, ['MAIL_TOKEN=changeme', 'MODE=x']);
  t('DS-1801 an item too short to be a prefix is said, and the others still count',
    [run('`ch` `changeme`').env, refused], [['MAIL_TOKEN=changeme', 'MODE=x'], '"ch" is no placeholder prefix']);
  t('DS-1801 and `none` keeps no placeholder', run('`none`').env, ['MODE=x']);
  writeFileSync(join(repo, '.env'), primary);
}

// A copy made before keys were left out (a kept worktree, a batch base): --base takes them out in place.
writeFileSync(join(wt, '.gitignore'), '.env\n.gitignore\n');
writeFileSync(join(wt, '.env'), 'OLD_API_KEY=sk-old\nLOCAL=1\n');
writeFileSync(join(wt, 'apps/web/.env.local'), 'THEME=dark\nWEB_API_KEY=sk-w\n');
const baseRun = () => spawnSync('bash', [join(BIN, 'copy-env.sh'), '--base'], { cwd: wt, env: { ...base, DESK_CONFIG: cfg }, encoding: 'utf8' });
const rb = baseRun();
t('AC1 --base takes the keys out of a copy already there and keeps its own settings',
  [rb.status, readFileSync(join(wt, '.env'), 'utf8')], [0, '# OLD_API_KEY left out by desk: workers hold no keys\nLOCAL=1\n']);
t('AC1 an untracked copy git does not ignore is stripped too',
  readFileSync(join(wt, 'apps/web/.env.local'), 'utf8'), 'THEME=dark\n# WEB_API_KEY left out by desk: workers hold no keys\n');
if (process.getuid?.() !== 0) {
  // A copy that can be neither read (stripped) nor removed may still hold a key: exit 3, which spawn-worker.sh refuses on.
  writeFileSync(join(wt, '.env'), 'OLD_API_KEY=sk-old\n'); chmodSync(join(wt, '.env'), 0o000); chmodSync(wt, 0o555);
  const r3 = baseRun();
  chmodSync(wt, 0o755); chmodSync(join(wt, '.env'), 0o600);
  t('a copy whose keys can be neither taken out nor removed is exit 3', [r3.status, /may still hold a key/.test(r3.stderr)], [3, true]);
}

// --existing (every worker start, a kept worktree's setup): strips what is there, never creates a file.
const existingRun = (config) => spawnSync('bash', [join(BIN, 'copy-env.sh'), '--existing'], { cwd: wt, env: { ...base, DESK_CONFIG: config }, encoding: 'utf8' });
writeFileSync(join(wt, '.env'), 'OLD_API_KEY=sk-old\nLOCAL=1\n');
rmSync(join(wt, 'apps/web/.env.local'));
const re = existingRun(cfg);
t('AC1 --existing takes the keys out of a copy already there',
  [re.status, readFileSync(join(wt, '.env'), 'utf8')], [0, '# OLD_API_KEY left out by desk: workers hold no keys\nLOCAL=1\n']);
t('--existing never copies a missing env file in (setup applies the database rule to a fresh one)', existsSync(join(wt, 'apps/web/.env.local')), false);
mkdirSync(join(wt, 'apps/old'), { recursive: true });
writeFileSync(join(wt, 'apps/old/.env.local'), 'OLD_API_KEY=sk-old\nMODE=x\n');
const rgone = existingRun(cfg);
t('AC1 --existing strips a copy at a path the row no longer lists, beside the paths it does',
  [rgone.status, readFileSync(join(wt, 'apps/old/.env.local'), 'utf8')], [0, '# OLD_API_KEY left out by desk: workers hold no keys\nMODE=x\n']);
rmSync(join(wt, 'apps/old'), { recursive: true });
writeFileSync(join(repo, 'primary.secrets'), 'OLD_API_KEY=sk-old\nMODE=x\n');
symlinkSync(join(repo, 'primary.secrets'), join(wt, '.env.staging'));
const rlink = existingRun(cfg);
t('a link to a primary checkout file is replaced by a stripped copy, and the original keeps its keys',
  [rlink.status, readFileSync(join(repo, 'primary.secrets'), 'utf8'), lstatSync(join(wt, '.env.staging')).isSymbolicLink(), readFileSync(join(wt, '.env.staging'), 'utf8')],
  [0, 'OLD_API_KEY=sk-old\nMODE=x\n', false, '# OLD_API_KEY left out by desk: workers hold no keys\nMODE=x\n']);
rmSync(join(wt, '.env.staging')); rmSync(join(repo, 'primary.secrets'));
const wtEnv = readFileSync(join(wt, '.env'), 'utf8'); rmSync(join(wt, '.env'));
const primaryEnv = readFileSync(join(repo, '.env'), 'utf8');
symlinkSync(join(repo, '.env'), join(wt, '.env'));
const rsame = existingRun(cfg);
t('AC1 a link to the primary checkout\'s file of the same name is replaced by a stripped copy, and the original keeps its keys',
  [rsame.status, readFileSync(join(repo, '.env'), 'utf8') === primaryEnv, lstatSync(join(wt, '.env')).isSymbolicLink(), readFileSync(join(wt, '.env'), 'utf8').includes('sk-abc')],
  [0, true, false, false]);
rmSync(join(wt, '.env')); linkSync(join(repo, '.env'), join(wt, '.env'));
const rhard = existingRun(cfg);
t('AC1 a hard link to the primary checkout\'s file is replaced by a stripped copy, never written through',
  [rhard.status, readFileSync(join(repo, '.env'), 'utf8') === primaryEnv, readFileSync(join(wt, '.env'), 'utf8').includes('sk-abc')], [0, true, false]);
const rprimary = spawnSync('bash', [join(BIN, 'copy-env.sh'), '--existing'], { cwd: repo, env: { ...base, DESK_CONFIG: cfg }, encoding: 'utf8' });
t('run from the primary checkout, its own env file is left as it is',
  [rprimary.status, readFileSync(join(repo, '.env'), 'utf8') === primaryEnv], [0, true]);
writeFileSync(join(wt, '.env'), wtEnv);
mkdirSync(join(T, 'outside'), { recursive: true });
writeFileSync(join(T, 'outside/.env'), 'OLD_API_KEY=sk-old\n');
symlinkSync(join(T, 'outside'), join(wt, 'linked'));
const rdir = spawnSync('node', [join(BIN, 'env-secrets.mjs'), 'strip', 'linked/.env', 'linked/.env'], { cwd: wt, encoding: 'utf8' });
t('strip refuses (exit 4) a destination whose directory resolves outside, and leaves it alone',
  [rdir.status, readFileSync(join(T, 'outside/.env'), 'utf8')], [4, 'OLD_API_KEY=sk-old\n']);
unlinkSync(join(wt, 'linked'));
t('the cleanup deletes the link to a directory and leaves the directory alone', [existsSync(join(wt, 'linked')), existsSync(join(T, 'outside/.env'))], [false, true]);
const cfgOf = (row) => { const p = join(T, `config-${row ? 'none' : 'unset'}.md`); writeFileSync(p, readFileSync(cfg, 'utf8').replace(/\| Env files \|.*\n/, row ? `| Env files | ${row} |\n` : '')); return p; };
for (const [label, config] of [['none', cfgOf('`none`')], ['unset', cfgOf('')]]) {
  mkdirSync(join(wt, 'apps/api'), { recursive: true });
  writeFileSync(join(wt, 'apps/api/.env.production'), 'API_TOKEN=abc\nMODE=prod\n');
  writeFileSync(join(wt, '.env'), 'OLD_API_KEY=sk-old\n');
  writeFileSync(join(wt, 'notes.env.ts'), 'API_TOKEN=abc\n');
  const rn = existingRun(config);
  t(`AC1 with §4 Env files ${label}, --existing still strips every untracked env file`,
    [rn.status, readFileSync(join(wt, 'apps/api/.env.production'), 'utf8'), readFileSync(join(wt, '.env'), 'utf8')],
    [0, '# API_TOKEN left out by desk: workers hold no keys\nMODE=prod\n', '# OLD_API_KEY left out by desk: workers hold no keys\n']);
  t(`with §4 Env files ${label}, a file not named as an env file is left alone`, readFileSync(join(wt, 'notes.env.ts'), 'utf8'), 'API_TOKEN=abc\n');
}
rmSync(join(wt, 'notes.env.ts'));
if (process.getuid?.() !== 0) {
  writeFileSync(join(wt, '.env'), 'OLD_API_KEY=sk-old\n'); chmodSync(join(wt, '.env'), 0o000); chmodSync(wt, 0o555);
  const r3e = existingRun(cfg);
  chmodSync(wt, 0o755); chmodSync(join(wt, '.env'), 0o600);
  t('--existing: a copy whose keys can be neither taken out nor removed is exit 3, at once', [r3e.status, /may still hold a key/.test(r3e.stderr)], [3, true]);
}
// An env file read-only for its owner (chmod 400, 440) is stripped in place, kept with its mode, never removed.
const wtBefore = readFileSync(join(wt, '.env'), 'utf8');
const tmpLeft = () => readdirSync(wt).filter((f) => f.startsWith('.env.tmp.'));
for (const m of [0o400, 0o440]) {
  writeFileSync(join(wt, '.env'), 'OLD_API_KEY=sk-old\nLOCAL=1\n'); chmodSync(join(wt, '.env'), m);
  const rro = existingRun(cfg);
  const kept = existsSync(join(wt, '.env'));
  t(`--existing strips an env file of mode ${m.toString(8)} in place and keeps its mode`,
    [rro.status, rro.stderr, kept && readFileSync(join(wt, '.env'), 'utf8'), kept && (statSync(join(wt, '.env')).mode & 0o777).toString(8), tmpLeft()],
    [0, '', '# OLD_API_KEY left out by desk: workers hold no keys\nLOCAL=1\n', m.toString(8), []]);
  if (kept) chmodSync(join(wt, '.env'), 0o600);
}
{
  const roPrim = readFileSync(join(repo, '.env'), 'utf8');
  chmodSync(join(repo, '.env'), 0o400); rmSync(join(wt, '.env'));
  const rro = spawnSync('bash', [join(BIN, 'copy-env.sh')], { cwd: wt, env: { ...base, DESK_CONFIG: cfg }, encoding: 'utf8' });
  chmodSync(join(repo, '.env'), 0o600);
  t('a copy from a primary env file of mode 400 seeds, stripped, with that mode',
    [rro.status, rro.stderr, readFileSync(join(wt, '.env'), 'utf8').includes('sk-abc'), (statSync(join(wt, '.env')).mode & 0o777).toString(8), readFileSync(join(repo, '.env'), 'utf8') === roPrim],
    [0, '', false, '400', true]);
  t('the copy of a mode 400 file leaves no temporary file', tmpLeft(), []);
  chmodSync(join(wt, '.env'), 0o600); writeFileSync(join(wt, '.env'), wtBefore);
}

// ---- DS-1375: webhook signing keys stay out of a worktree and out of what a worker prints -------------
{
  const whsec = (n) => `whsec_${'Q7w2E9r4T1y6U3i8O5p0A2s7'.slice(n)}${n}`;
  const hooks = `CLERK_WEBHOOK_SECRET=${whsec(1)}\nSTRIPE_WEBHOOK_SECRET="${whsec(2)}"\nNEXT_PUBLIC_APP_URL=http://localhost:3000\n`;
  const prim = join(T, 'hooks-repo'), hwt = join(T, 'hooks-wt'), bwt = join(T, 'hooks-base');
  execFileSync('git', ['init', '-q', '-b', 'main', prim], { env: base });
  writeFileSync(join(prim, '.gitignore'), '.env*\n');
  execFileSync('git', ['-C', prim, 'add', '.gitignore'], { env: base });
  execFileSync('git', ['-C', prim, 'commit', '-q', '-m', 'init'], { env: base });
  execFileSync('git', ['-C', prim, 'worktree', 'add', '-q', '-b', 'fix/a', hwt], { env: base });
  execFileSync('git', ['-C', prim, 'worktree', 'add', '-q', '-b', 'batch/b', bwt], { env: base });
  writeFileSync(join(prim, '.env.local'), hooks);
  mkdirSync(join(prim, 'apps/web'), { recursive: true });
  writeFileSync(join(prim, 'apps/web/.env.local'), hooks);
  const cfgRow = (row) => { const p = join(T, `hooks-${row.length}.md`); writeFileSync(p, readFileSync(cfg, 'utf8').replace(/\| Env files \|.*\n/, `| Env files | ${row} |\n`).replace(repo, prim)); return p; };
  const both = cfgRow('`.env.local` `apps/web/.env.local`');
  const held = (dir) => ['.env.local', 'apps/web/.env.local'].filter((f) => existsSync(join(dir, f)) && readFileSync(join(dir, f), 'utf8').includes('whsec_'));
  const rn = spawnSync('bash', [join(BIN, 'copy-env.sh')], { cwd: hwt, env: { ...base, DESK_CONFIG: both }, encoding: 'utf8' });
  t('DS-1375 AC1 a worktree seeded from whsec_ files holds neither webhook key, and keeps the other settings',
    [rn.status, held(hwt), readFileSync(join(hwt, '.env.local'), 'utf8').includes('NEXT_PUBLIC_APP_URL=http://localhost:3000')], [0, [], true]);
  t('DS-1375 AC1 it names both as left out', /left out, as keys: CLERK_WEBHOOK_SECRET STRIPE_WEBHOOK_SECRET/.test(rn.stdout), true);
  // The --base path: a batch base's copies made before keys were left out, one at a path the row no
  // longer lists.
  writeFileSync(join(bwt, '.env.local'), hooks);
  mkdirSync(join(bwt, 'apps/web'), { recursive: true });
  writeFileSync(join(bwt, 'apps/web/.env.local'), hooks);
  const rb2 = spawnSync('bash', [join(BIN, 'copy-env.sh'), '--base'], { cwd: bwt, env: { ...base, DESK_CONFIG: cfgRow('`.env.local`') }, encoding: 'utf8' });
  t('DS-1375 AC1 --base takes both webhook keys out of a base\'s copies, one at a path the row does not list included',
    [rb2.status, held(bwt), readFileSync(join(bwt, 'apps/web/.env.local'), 'utf8').includes('NEXT_PUBLIC_APP_URL=')], [0, [], true]);
  writeFileSync(join(bwt, 'apps/web/.env.local'), hooks);
  const rnone = spawnSync('bash', [join(BIN, 'copy-env.sh'), '--base'], { cwd: bwt, env: { ...base, DESK_CONFIG: cfgRow('`none`') }, encoding: 'utf8' });
  t('DS-1375 AC1 --base with §4 Env files none still strips an env file already there', [rnone.status, held(bwt)], [0, []]);
  // The batch base's sync (base-sync.mjs seedEnvFiles) runs it on every sync, not only on one that lacks a file.
  const seedJs = `import { seedEnvFiles } from ${JSON.stringify(join(BIN, 'base-sync.mjs'))}; console.log(JSON.stringify(seedEnvFiles({ main: ${JSON.stringify(prim)}, path: ${JSON.stringify(bwt)} })));`;
  for (const row of ['`.env.local`', '`none`']) {
    writeFileSync(join(bwt, '.env.local'), hooks); writeFileSync(join(bwt, 'apps/web/.env.local'), hooks);
    const rs = spawnSync('node', ['--input-type=module', '-e', seedJs], { cwd: bwt, env: { ...base, DESK_CONFIG: cfgRow(row) }, encoding: 'utf8' });
    t(`DS-1375 AC1 a base sync whose env files are all there takes their keys out (Env files ${row})`, [rs.status, held(bwt)], [0, []]);
  }
  // A later sync, with nothing left to take out, leaves the files untouched, so the base gate's
  // commands never read one part-written.
  const ino = () => ['.env.local', 'apps/web/.env.local'].map((f) => statSync(join(bwt, f)).ino);
  const was = ino();
  const again = spawnSync('node', ['--input-type=module', '-e', seedJs], { cwd: bwt, env: { ...base, DESK_CONFIG: cfgRow('`.env.local`') }, encoding: 'utf8' });
  t('DS-1375 a base sync with no key left to take out rewrites no env file', [again.status, ino()], [0, was]);

  // AC2: a worker in that worktree loads the env files and prints its environment. Its process starts
  // with the variables spawn-worker.sh clears (env-secrets.mjs names --keep-worker; test_lever_pin.mjs
  // runs it) taken out of the orchestrator's, here holding both keys as a shell that sourced the
  // primary's file would.
  const outer = { ...base, CLERK_WEBHOOK_SECRET: whsec(1), STRIPE_WEBHOOK_SECRET: whsec(2) };
  const cleared = spawnSync('node', [join(BIN, 'env-secrets.mjs'), 'names', '--keep-worker'], { env: outer, encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  const worker = Object.fromEntries(Object.entries(outer).filter(([k]) => !cleared.includes(k)));
  const loadJs = "const fs=require('fs');for(const f of ['.env.local','apps/web/.env.local'])for(const l of fs.readFileSync(f,'utf8').split('\\n')){const m=/^([A-Za-z_][A-Za-z0-9_]*)=\"?([^\"]*)\"?$/.exec(l);if(m)process.env[m[1]]=m[2];}console.log(JSON.stringify(process.env))";
  const loadPy = "import os,re\nfor f in ['.env.local','apps/web/.env.local']:\n  for l in open(f).read().split('\\n'):\n    m=re.match(r'^([A-Za-z_][A-Za-z0-9_]*)=\"?([^\"]*)\"?$',l)\n    if m: os.environ[m.group(1)]=m.group(2)\nprint(dict(os.environ))";
  const runs = [['node -e', 'node', ['-e', loadJs]], ['printenv after a dotenv load', 'bash', ['-c', 'set -a; . ./.env.local; . apps/web/.env.local; printenv']]];
  if (spawnSync('python3', ['--version']).status === 0) runs.push(['python -c', 'python3', ['-c', loadPy]]);
  for (const [label, cmd, args] of runs) {
    const o = spawnSync(cmd, args, { cwd: hwt, env: worker, encoding: 'utf8' });
    t(`DS-1375 AC2 ${label} in the worktree prints the settings and no whsec_ value`,
      [o.status, o.stdout.includes('http://localhost:3000'), o.stdout.includes('whsec_')], [0, true, false]);
  }
}

// ---- with-lock.sh runs a worker's command with no key -----------------------------------------------
const lockDir = join(T, 'locks'); mkdirSync(lockDir);
const keyEnv = { OPENAI_API_KEY: 'sk-1', SLACK_BOT_TOKEN: 'xoxb-2', FOO_URL: 'AKIA3', LOG_LEVEL: 'debug', DESK_EXIT_KEY: 'DS-1' };
const lockEnv = { ...base, ...keyEnv, DESK_LOCK_DIR: lockDir, DESK_LEASE_DIR: lockDir, DESK_TEST_LOCK_SLOTS: '1', DESK_CACHE_DIR: '' };
const envOf = (cls, extra) => {
  const o = spawnSync('bash', [join(BIN, 'with-lock.sh'), cls, '--', 'env'], { cwd: wt, env: { ...lockEnv, ...extra }, encoding: 'utf8' });
  return Object.keys(keyEnv).filter((k) => o.stdout.split('\n').some((l) => l.startsWith(`${k}=`)));
};
t('AC3 a worker\'s test run under the lock holds no key variable, and keeps the rest', envOf('test', { DESK_AUTOPILOT_WORKER: '1' }), ['LOG_LEVEL', 'DESK_EXIT_KEY']);
t('AC3 so does its nolock command (a dev server)', envOf('nolock', { DESK_AUTOPILOT_WORKER: '1' }), ['LOG_LEVEL', 'DESK_EXIT_KEY']);
t('outside a worker the environment is left as it is', envOf('nolock', {}), Object.keys(keyEnv));
// DS-1144 AC4: every command desk starts (DESK_NO_KEYS=1), not only a worker's, holds no key.
t('DS-1144 AC4 a command desk starts under the lock holds no key variable', envOf('test', { DESK_NO_KEYS: '1' }), ['LOG_LEVEL', 'DESK_EXIT_KEY']);
{
  const o = spawnSync('bash', [join(BIN, 'with-lock.sh'), 'nolock', '--', 'env'], { cwd: wt, encoding: 'utf8',
    env: { ...lockEnv, DESK_NO_KEYS: '1', AWS_PROFILE: 'prod', AWS_SHARED_CREDENTIALS_FILE: '/home/u/.aws/credentials', KUBECONFIG: '/home/u/.kube/config', AWS_REGION: 'eu-west-2' } });
  const line = (k) => o.stdout.split('\n').find((l) => l.startsWith(`${k}=`)) ?? null;
  t('DS-1144 AC2/AC4 no cloud profile, and each credentials path points at nothing so no SDK falls back to the default files',
    ['AWS_PROFILE', 'AWS_SHARED_CREDENTIALS_FILE', 'AWS_CONFIG_FILE', 'KUBECONFIG', 'AWS_EC2_METADATA_DISABLED', 'AWS_REGION'].map(line),
    [null, 'AWS_SHARED_CREDENTIALS_FILE=/dev/null', 'AWS_CONFIG_FILE=/dev/null', 'KUBECONFIG=/dev/null', 'AWS_EC2_METADATA_DISABLED=true', 'AWS_REGION=eu-west-2']);
  const { runItem } = await import('../desk/bin/baseline.mjs');
  const ran = runItem({ bin: BIN, root: wt, dir: '.', cmd: 'env', lock: 'nolock', env: lockEnv });
  t('DS-1144 AC4 a format, codegen, build or test item desk runs (baseline.mjs runItem) holds no key variable',
    Object.keys(keyEnv).filter((k) => ran.out.split('\n').some((l) => l.startsWith(`${k}=`))), ['LOG_LEVEL', 'DESK_EXIT_KEY']);
}
const fakeBin = join(T, 'fakebin'); mkdirSync(fakeBin);
writeFileSync(join(fakeBin, 'node'), '#!/bin/sh\nexit 1\n'); chmodSync(join(fakeBin, 'node'), 0o755);
const failed = spawnSync('bash', [join(BIN, 'with-lock.sh'), 'nolock', '--', 'echo', 'RAN'], { cwd: wt, env: { ...lockEnv, DESK_AUTOPILOT_WORKER: '1', PATH: `${fakeBin}:${process.env.PATH}` }, encoding: 'utf8' });
t('AC3 a worker\'s command is not run when the key variables cannot be listed', [failed.status, failed.stdout.includes('RAN')], [2, false]);

// ---- desk-env lines refuses a worker an env file -----------------------------------------------------
const dirs = [wt];
t('AC2 readRefusal refuses a worker its worktree\'s env files',
  ['.env', 'apps/web/.env.local', '.env.production.local', '.env.production', '.ENV'].map((p) => /env file/.test(readRefusal(join(wt, p), { dirs }) ?? '')), [true, true, true, true, true]);
t('AC2 and a §4 Env files path the sidecar names', /env file/.test(readRefusal(join(wt, 'config/app.secrets'), { dirs, envFiles: [join(wt, 'config/app.secrets')] }) ?? ''), true);
t('AC2 an example env file and ordinary files are not', [readRefusal(join(wt, '.env.example'), { dirs }), readRefusal(join(wt, 'src.env.ts'), { dirs })], [null, null]);
t('outside a worker desk-env lines refuses no env file', readRefusal(join(wt, '.env'), {}), null);

console.log(`env-secrets: ${fails ? `${fails} failed` : 'all passed'}`);
process.exit(fails ? 1 : 0);
