// suite: pass slow calls (each subprocess a pass runs past the threshold, named with its phase; the pass's own clock)
// layer: L2
// covers: desk/bin/pass-metrics.mjs desk/bin/pass/clock.mjs
// Its cases start real subprocesses (sleep, true, echo) and time them, so it sits apart from the
// in-process pass metrics suite.
import { watchSlowCalls, passClock } from '../desk/bin/pass-metrics.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

// Read through the module's namespace, as a module that imported them by name reads them: live.
const CP = await import('node:child_process');
let phase = 'spawn';
// Margins wide enough for a loaded machine: the threshold sits well above `true` and the sleeps well apart.
const watch = watchSlowCalls({ phase: () => phase, over: 400 });
CP.execFileSync('sleep', ['1']);
phase = 'reconcile';
CP.spawnSync('true');
CP.spawnSync('sleep', ['0.5']);
const calls = watch.calls();
t('DS-1703 AC2 each subprocess past the threshold is named with the phase that ran it, slowest first', JSON.stringify(calls.map((c) => [c.cmd, c.phase])), '[["sleep 1","spawn"],["sleep 0.5","reconcile"]]');
t('DS-1703 AC2 and with its milliseconds', calls.every((c) => c.ms >= 400), true);
// One started without waiting is timed to its close, under the phase it started in.
phase = 'health';
const child = CP.spawn('sleep', ['0.6']);
phase = 'spawn loop';
await new Promise((res) => child.on('close', res));
const awaited = watch.calls().find((c) => c.cmd === 'sleep 0.6');
t('DS-1703 AC2 a subprocess the pass starts and awaits is named too, with the phase it started in', awaited?.phase, 'health');
const { promisify: toPromise } = await import('node:util');
t('DS-1703 AC2 execFile still promisifies to stdout and stderr', (await toPromise(CP.execFile)('echo', ['hi'])).stdout, 'hi\n');
t('DS-1703 AC2 total counts every slow call', watch.total() === watch.calls().length && watch.total() >= 3, true);

// The pass's own clock: a slow call before start() is the load's, the fields its line carries add up.
const pc = passClock({ over: 400 });
CP.execFileSync('sleep', ['0.5']);
const before = Date.now();
const startedAt = pc.start();
pc.mark('reconcile');
CP.execFileSync('sleep', ['0.1']);
const fields = pc.fields();
t('DS-1703 AC1 start() gives the pass\'s start as an ISO string', Date.parse(startedAt) >= before && startedAt === new Date(Date.parse(startedAt)).toISOString(), true);
t('DS-1703 AC1 the clock\'s fields carry duration_ms and the phases, which add up to it', [Object.keys(fields.phases).join(), Object.values(fields.phases).reduce((a, b) => a + b, 0) === fields.duration_ms, fields.duration_ms >= 100].join(), 'setup,reconcile,true,true');
t('DS-1703 AC2 a subprocess run before the pass starts is named under load', fields.slow_calls?.find((c) => c.cmd === 'sleep 0.5')?.phase, 'load');

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
