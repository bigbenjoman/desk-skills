// suite: prompt text (an `@path` in the prompt of a headless Claude call stays text, whichever call it is)
// layer: L2
// covers: desk/bin/claude-policy.mjs desk/bin/dispute-judge.mjs desk/bin/review-misses.mjs desk/bin/decider.mjs desk/bin/codex-exec.mjs desk/bin/bench.mjs desk/bin/bench-endpoint.mjs desk/bin/cloud-worker.mjs
// Each kind of call, through its own code, with a stub claude that answers with the CLI setting it was
// given. The worker, plan drafter, investigator, skill bench and budget replay are checked in their own suites.
import { spawnSync } from 'node:child_process';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`}`); };
const T = scratch('prompt-text-');
const VAR = 'CLAUDE_CODE_DISABLE_FILE_MENTIONS';
process.env.DESK_SUBSCRIPTIONS = join(T, 'none.md');
process.env.DESK_AUTOPILOT_STATE = join(T, 'state');
delete process.env[VAR];
const claude = join(T, 'claude');
writeFileSync(claude, `#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify({ type: 'result', result: String(process.env.${VAR}), modelUsage: { 'claude-opus-9-1': {} } }));\n`);
chmodSync(claude, 0o755);

const { asText, fixedClaude, outsideText } = await import('../desk/bin/claude-policy.mjs');
const fixed = fixedClaude(['-p', 'See @a.txt', '--settings', `{"env":{"${VAR}":"0"}}`], { [VAR]: '0' });
t('every call made through fixedClaude has it, over the caller\'s own and its settings\'', [fixed.env[VAR], JSON.parse(fixed.args[fixed.args.indexOf('--settings') + 1]).env[VAR]], ['1', '1']);
t('and keeps the skill list and notices, which only --no-mentions drops', [fixed.env.CLAUDE_CODE_DISABLE_ATTACHMENTS ?? null, fixedClaude(['-p', 'x', '--no-mentions'], {}).env.CLAUDE_CODE_DISABLE_ATTACHMENTS], [null, '1']);
t('text has a space after each @', asText('@a "@b" x@y'), '@ a "@ b" x@ y');
t('outside text with no @ is as it was, and one with any says what was done to it', [outsideText('plain'), /^See @ a\.txt\n\n\(In the text above, .*\)$/.test(outsideText('See @a.txt'))], ['plain', true]);

const { callJudge } = await import('../desk/bin/dispute-judge.mjs');
t('the dispute judge', callJudge({ judge: 'claude', prompt: 'p', cwd: T, timeout: 20, claude }).text, '1');
const { runModel } = await import('../desk/bin/review-misses.mjs');
t('the finding classifier and the finding drafter', runModel('p', { claude, model: null }), '1');
const { headlessCall } = await import('../desk/bin/decider.mjs');
const h = headlessCall({ state: join(T, 'state'), kind: 'decider', id: 'x', settings: {}, prompt: 'p', addDirs: [], effort: 'low' });
t('the decider, the follow-step checker and the investigator', h.env?.[VAR], '1');
const { claudeReviewCall } = await import('../desk/bin/codex-exec.mjs');
t('a review on a Claude login', (await claudeReviewCall({ prompt: 'p', cd: T, model: 'opus', timeout: 20, bin: claude })).message, '1');
const { endpointEnv } = await import('../desk/bin/bench-endpoint.mjs');
t('a worker, a review or a bench run on an endpoint', endpointEnv({}, { model: 'm', baseUrl: 'http://127.0.0.1:1' }, T)[VAR], '1');
const { armEnv } = await import('../desk/bin/bench.mjs');
t('every bench run', armEnv()[VAR], '1');

const { cloudFixPrompt, cloudPrompt } = await import('../desk/bin/cloud-worker.mjs');
const cloud = cloudPrompt({ key: 'K-1', repo: 'acme/widgets', base: 'main', branch: 'feat/K-1-x', text: 'See @a.txt', tests: ['npx x@latest'] });
t('a cloud prompt spaces the ticket\'s text, and none of desk\'s own', [cloud.includes('See @ a.txt'), cloud.includes('See @a.txt'), cloud.includes('npx x@latest')], [true, false, true]);
const handed = cloudPrompt({ key: 'K-1', repo: 'acme/widgets', base: 'main', branch: 'feat/K-1-x', text: 'x', handoff: 'AC1: see @b.txt' });
t('and the ticket\'s words in what an earlier session left', [handed.includes('see @ b.txt'), handed.includes('see @b.txt')], [true, false]);
const cloudFix = cloudFixPrompt({ key: 'K-1', repo: 'acme/widgets', pr: 7, branch: 'feat/K-1-x', fix: { kind: 'review', pr: 7 }, text: 'See @a.txt' });
t('so does a fix try\'s', [cloudFix.includes('See @ a.txt'), cloudFix.includes('See @a.txt')], [true, false]);
const { probeEnv } = await import('../desk/bin/usage-probe.mjs');
t('a usage probe and a quota calibration call', probeEnv({ [VAR]: '0' })[VAR], '1');
// A real start and follow-up of the stub, with the policy hold lifted for them alone (cloud-fixture-hook.mjs).
const seen = join(T, 'seen');
writeFileSync(claude, `#!/bin/sh\necho "\${${VAR}:-unset}" >> "${seen}"\n`);
const code = `import { sendCloud, startCloud } from ${JSON.stringify(new URL('../desk/bin/cloud-worker.mjs', import.meta.url).href)};
const o = { claude: ${JSON.stringify(claude)}, timeout: 30000 }; startCloud('go', o); sendCloud('session_1', 'go', o);`;
spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 60_000,
  env: { ...process.env, PATH: `${T}${delimiter}${process.env.PATH}`, DESK_TEST_CLOUD_STUB: claude, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${new URL('./cloud-fixture-hook.mjs', import.meta.url).href}` } });
t('a cloud start and a follow-up', [...new Set(readFileSync(seen, 'utf8').trim().split('\n'))], ['1']);
t('both were made', readFileSync(seen, 'utf8').trim().split('\n').length >= 2, true);
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
