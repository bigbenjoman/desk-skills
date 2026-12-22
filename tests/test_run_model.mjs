// suite: run model (review-misses.mjs runModel's options: the whole JSON output, and the default model)
// layer: L2
// covers: desk/bin/review-misses.mjs
// desk-findings.mjs runs its call through runModel, with the whole JSON output (`raw`) and the default
// model where §3b names none (`model: null`). A stub claude echoes its argv as the reply.
import { writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';
import * as RM from '../desk/bin/review-misses.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const bin = join(scratch('run-model-claude-'), 'claude');
writeFileSync(bin, `#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify({ result: 'ok', total_cost_usd: 0.02, argv: process.argv.slice(2) }));\n`);
chmodSync(bin, 0o755);
// No subscriptions file: the call keeps the caller's environment.
process.env.DESK_SUBSCRIPTIONS = join(scratch('run-model-subs-'), 'none.md');
const env = { ...process.env, DESK_SUBSCRIPTION: '' };

const raw = RM.runModel('p', { claude: bin, env, raw: true, model: null });
const got = typeof raw === 'string' ? JSON.parse(raw) : {};
t('issue-1592 runModel raw gives the whole JSON output, cost included', got.total_cost_usd, 0.02);
t('issue-1592 runModel with model null passes pinned Opus', (got.argv ?? []).join(' ').includes('--model claude-opus-5-5'), true);
const named = JSON.parse(RM.runModel('p', { claude: bin, env, raw: true, model: 'sonnet' }) ?? '{}');
t('issue-1592 runModel with a model passes it', (named.argv ?? []).join(' ').includes('--model claude-sonnet-5-5'), true);
t('runModel by default gives the reply text', RM.runModel('p', { claude: bin, env }), 'ok');
t('#1422 a runModel the login refuses makes no call', RM.runModel('p', { claude: bin, env, refused: () => 'refused' }), RM.NOT_RUN);
const held = () => ({ login: null, env, wait: 'held on the weekly limit', refuse: null });
t('issue-1592 with waitOnHold, a subscription held at its limit makes no call', RM.runModel('p', { claude: bin, env, login: held, waitOnHold: true }), RM.NOT_RUN);
t('issue-1592 without it, a held subscription still runs (triage\'s behaviour)', RM.runModel('p', { claude: bin, env, login: held }), 'ok');

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
