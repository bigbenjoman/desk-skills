// suite: Sentry config rows (template, schema, setup interview) and desk-env sentry's token handling
// layer: L2
// covers: desk/bin/desk-env.mjs desk/bin/config-schema.mjs desk-config.md skills/desk-setup/references/permission-rows.md
// Scratch directories only. The token is handed to curl on stdin and to nothing else.
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CONFIG_ROWS, PERMISSION_KEYS } from '../desk/bin/desk-env.mjs';
import { ROWS, TYPES, parseRow, forcedRows, sentryRuleOf } from '../desk/bin/config-schema.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'desk', 'bin', 'desk-env-cli.mjs');
const tpl = readFileSync(join(ROOT, 'desk-config.md'), 'utf8');
const rowsMd = readFileSync(join(ROOT, 'skills', 'desk-setup', 'references', 'permission-rows.md'), 'utf8');
const T = scratch('desk-sentry-');
const TOKEN = 'sntryu_0123456789abcdefSECRETvalue';

// AC1: a §4 Sentry block with the org, projects, environment and token file, `none` meaning no Sentry.
const sentryBlock = tpl.split('### Sentry')[1]?.split('\n### ')[0] ?? '';
for (const [id, label] of [['sentry-org', 'Sentry org'], ['sentry-projects', 'Sentry projects'], ['sentry-environment', 'Sentry environment'], ['sentry-token-file', 'Sentry token file']]) {
  t(`AC1 §4 ${label} is in the template's Sentry block`, sentryBlock.includes(`| ${label} | \`TODO\``), true);
  t(`AC1 desk-env reads ${id} from §4`, `${CONFIG_ROWS[id]?.section}/${CONFIG_ROWS[id]?.row}`, `4/${label}`);
}
t('AC1 Sentry org says none means no Sentry', /\| Sentry org \|[^\n]*`none`: this repo has no Sentry/.test(tpl), true);
t('AC1 the token file row names a path, never the token', /\| Sentry token file \|[^\n]*the path, never the token/.test(tpl), true);

// AC2: sentry-read and investigator-run, recommended ask in the template and the setup interview.
for (const k of ['sentry-read', 'investigator-run']) {
  t(`AC2 ${k} is a §3 key desk-env reads`, PERMISSION_KEYS[k], k);
  t(`AC2 ${k} is recommended ask in the template`, new RegExp(`^\\| \`${k}\` \\|[^\\n]*\\| \`ask\` \\| \`TODO\` \\|$`, 'm').test(tpl), true);
  t(`AC2 ${k} is recommended ask in permission-rows.md`, rowsMd.split('\n').some((l) => l.startsWith(`| \`${k}\` | ask |`)), true);
  t(`AC2 ${k} writes no harness rule`, rowsMd.split('\n').find((l) => l.startsWith(`| \`${k}\` |`))?.trim().endsWith('| — |'), true);
}
const forced = forcedRows((id) => (id === 'sentry-org' ? ['none'] : null)).map((r) => `${r.id}=${r.value}`).sort().join(' ');
t('AC2 Sentry org none settles both grants as no', forced, 'investigator-run=no sentry-read=no');

// AC3: the anomaly rule, investigations per day and investigator labels in §3b.
for (const [id, label] of [['sentry-anomaly-rule', 'Sentry anomaly rule'], ['investigations-per-day', 'Investigations per day'], ['investigator-labels', 'Investigator labels']]) {
  t(`AC3 §3b ${label} is in the template`, new RegExp(`^\\| ${label} \\|`, 'm').test(tpl), true);
  t(`AC3 desk-env reads ${id} from §3b`, `${CONFIG_ROWS[id]?.section}/${CONFIG_ROWS[id]?.row}`, `3b/${label}`);
}
const ruleRow = ROWS.find((e) => e.id === 'sentry-anomaly-rule');
t('AC3 the rule reads its query and both counts', JSON.stringify(sentryRuleOf('is:unresolved level:error; events >= 20; users >= 3')), '{"query":"is:unresolved level:error","events":20,"users":3}');
t('AC3 a query may hold a ; of its own', sentryRuleOf('message:"a;b"; events>=1; users>=2')?.query, 'message:"a;b"');
t('AC3 the rule row takes none', parseRow(ruleRow, ['none']).value, 'none');
t('AC3 a rule with no counts is refused', !!parseRow(ruleRow, ['is:unresolved']).error, true);
t('AC3 a rule with one count is refused', !!TYPES['sentry-rule'].parse('is:unresolved; events >= 5').error, true);
t('AC3 investigations per day defaults to 0, so nothing runs unset', ROWS.find((e) => e.id === 'investigations-per-day').default, '0');

// AC5 and AC6, end to end through the CLI.
const tokenFile = join(T, 'sentry-token');
const conf = ({ org = '`acme`', projects = '`voicepa-web` `voicepa-api`', env = '`production`', file = `\`${tokenFile}\``, read = '`yes`', perDay = '`2`' } = {}) => {
  const c = join(T, 'config.md');
  writeFileSync(c, '## 3. Permissions\n\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n'
    + `| \`sentry-read\` | Read Sentry | \`ask\` | ${read} |\n\n`
    + '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n'
    + '| Sentry anomaly rule | `none` | `is:unresolved level:error; events >= 20; users >= 3` |\n'
    + `| Investigations per day | \`3\` | ${perDay} |\n`
    + '| Investigator labels | `sentry` | `sentry` `autopilot` |\n\n'
    + '## 4. Tracker, tools and team\n\n### Sentry\n\n| Field | Value |\n|---|---|\n'
    + `| Sentry org | ${org} |\n| Sentry projects | ${projects} |\n| Sentry environment | ${env} |\n| Sentry token file | ${file} |\n`);
  return c;
};
// A stand-in for curl, first on PATH, records its argv and its stdin, so both ends are checked.
const argvFile = join(T, 'argv');
const stdinFile = join(T, 'stdin');
writeFileSync(join(T, 'curl'), `#!/bin/sh\nprintf '%s\\n' "$@" > "${argvFile}"\ncat > "${stdinFile}"\necho '[]'\n`);
chmodSync(join(T, 'curl'), 0o755);
const curlRan = () => readFileSync(argvFile, 'utf8') !== '';
const run = (args, { worker = false, config = conf(), input } = {}) => {
  writeFileSync(argvFile, ''); writeFileSync(stdinFile, '');
  const env = { ...process.env, DESK_CONFIG: config, DESK_MACHINE: join(T, 'none.md'), HOME: T, PATH: `${T}:${process.env.PATH}` };
  delete env.DESK_AUTOPILOT_WORKER;
  if (worker) env.DESK_AUTOPILOT_WORKER = '1';
  const r = spawnSync('node', [BIN, ...args], { encoding: 'utf8', env, input });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const leaks = (r) => r.out.includes(TOKEN) || r.err.includes(TOKEN);

writeFileSync(tokenFile, `${TOKEN}\n`);
chmodSync(tokenFile, 0o600);
let r = run(['sentry']);
t('AC5 a set block with a 600 token file is on', `${r.code} ${/^SENTRY=on$/m.test(r.out)}`, '0 true');
t('AC5 it reads the org, projects and environment', ['ORG=\'acme\'', 'PROJECTS=\'voicepa-web voicepa-api\'', 'ENVIRONMENT=\'production\''].every((l) => r.out.includes(l)), true);
t('AC5 it reads the rule, the cap and the labels', ['RULE=\'is:unresolved level:error\'', 'MIN_EVENTS=20', 'MIN_USERS=3', 'PER_DAY=2', 'LABELS=\'sentry autopilot\''].every((l) => r.out.includes(l)), true);
t('AC6 the status never prints the token', leaks(r), false);

chmodSync(tokenFile, 0o644);
r = run(['sentry']);
t('AC5 a token file others can read turns Sentry off', `${r.code} ${/^SENTRY=off$/m.test(r.out)}`, '3 true');
t('AC5 and says so, naming the fix', /readable by others \(mode 644\): chmod 600 /.test(r.err), true);
t('AC5 that report never holds the token', leaks(r), false);
r = run(['sentry', 'api', 'organizations/acme/issues/']);
t('AC5 api refuses a token file others can read, before curl runs', `${r.code} ${r.out} ${curlRan()}`, '3  false');
chmodSync(tokenFile, 0o640);
t('AC5 group-readable is readable by others too', run(['sentry']).code, 3);
chmodSync(tokenFile, 0o600);

r = run(['sentry'], { config: conf({ file: `\`${join(T, 'absent')}\`` }) });
t('AC5 a missing token file turns Sentry off and says so', `${r.code} ${/token file \S+absent is missing/.test(r.err)}`, '3 true');
writeFileSync(join(T, 'empty'), ''); chmodSync(join(T, 'empty'), 0o600);
r = run(['sentry'], { config: conf({ file: `\`${join(T, 'empty')}\`` }) });
t('AC5 an empty token file turns Sentry off', `${r.code} ${/is empty/.test(r.err)}`, '3 true');
r = run(['sentry'], { config: conf({ org: '`none`' }) });
t('§4 Sentry org none is Sentry off', `${r.code} ${/"Sentry org" is none/.test(r.err)}`, '3 true');
r = run(['sentry'], { config: conf({ projects: '`TODO` (project slugs)' }) });
t('an unset Sentry projects row is Sentry off', `${r.code} ${/"Sentry projects" is unset/.test(r.err)}`, '3 true');

r = run(['sentry'], { config: conf({ perDay: '`2.5`' }) });
t('a daily cap that is not a whole number reads as 0', /^PER_DAY=0$/m.test(r.out), true);

// AC6: desk-env runs curl itself and hands it the token as a config on stdin, and nowhere else.
r = run(['sentry', 'api', 'organizations/acme/issues/?query=is%3Aunresolved']);
t('AC6 api runs curl and prints only what curl prints', `${r.code} ${r.out}`, '0 []\n');
t('AC6 curl reads the bearer header on stdin', readFileSync(stdinFile, 'utf8'), `header = "Authorization: Bearer ${TOKEN}"\n`);
const argv = readFileSync(argvFile, 'utf8');
t('AC6 curl reads its config from stdin, for the one Sentry URL', argv, '-sS\n--fail-with-body\n-K\n-\nhttps://sentry.io/api/0/organizations/acme/issues/?query=is%3Aunresolved\n');
t('AC6 the token is on no argv', argv.includes(TOKEN), false);
t('AC6 and in nothing desk-env printed', leaks(r), false);
r = run(['sentry', 'api', 'organizations/acme/issues/'], { config: conf({ read: '`no`' }) });
t('AC6 api refuses at sentry-read no, before curl runs', `${r.code} ${leaks(r)} ${/sentry-read is no/.test(r.err)} ${curlRan()}`, '4 false true false');
r = run(['sentry', 'api', 'organizations/acme/issues/'], { config: conf({ read: '`TODO`' }) });
t('AC6 an unset sentry-read reads as no', `${r.code} ${curlRan()}`, '4 false');
r = run(['sentry', 'api', 'organizations/acme/issues/'], { config: conf({ read: '`ask`' }) });
t('AC6 at ask, api refuses without --approved, naming it', `${r.code} ${/pass --approved/.test(r.err)} ${curlRan()}`, '4 true false');
r = run(['sentry', 'api', '--approved', 'organizations/acme/issues/'], { config: conf({ read: '`ask`' }) });
t('AC6 at ask, --approved once the user said yes runs it', `${r.code} ${curlRan()}`, '0 true');
r = run(['sentry', 'api', '--approved', 'organizations/acme/issues/'], { config: conf({ read: '`ask`' }), worker: true });
t('AC6 an autopilot worker needs sentry-read yes, --approved or not', `${r.code} ${leaks(r)} ${curlRan()}`, '4 false false');
for (const p of ['/organizations/acme/', 'https://evil.example/x', 'organizations/../../x', '-K']) {
  t(`AC6 api takes only a path under /api/0/, not ${p}`, `${run(['sentry', 'api', p]).code} ${curlRan()}`, '2 false');
}
t('AC6 the old curl-config form is gone', run(['sentry', 'curl-config']).code, 2);
t('AC6 api takes one path', run(['sentry', 'api', 'a/', 'b/']).code, 2);

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
