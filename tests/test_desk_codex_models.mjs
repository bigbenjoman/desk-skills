// suite: desk-codex models (a configured model the login refuses or does not list: its fallback, or a fault)
// layer: L2
// covers: desk/bin/desk-codex.mjs desk/bin/codex-catalog.mjs desk/bin/codex-exec.mjs desk/bin/codex-refusals.mjs desk/bin/needs-you-logins.mjs
// Runs desk-codex and codex-exec.mjs review against the fake codex of tests/desk_codex_setup.mjs. How a call runs, times out and is
// logged, and how long a probe stands, is test_desk_codex.mjs.
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { codexRefusedItems } from '../desk/bin/needs-you-logins.mjs';
import { CATALOG, LISTED_MODELS, T, argv, catalog, codex, config, env, finish, mode, pair, record, root, t } from './desk_codex_setup.mjs';

// DS-1474, DS-1664: a configured model the subscription will not serve is recorded and its role runs
// again at its fallback; only with no fallback left is it a configuration fault, named with its role
// and the setting, never a plain failure the review reads as codex unusable.
const fault = (role, model) => new RegExp(`config fault: config §3b Codex review \\(codex-models\\) ${role} model ${model} is not servable`);
const fellBack = (role, model, to) => new RegExp(`model fallback: config §3b Codex review \\(codex-models\\) ${role} model ${model} is not servable on .*, so the ${role} runs at ${to};`);
const probeRecord = () => JSON.parse(readFileSync(record, 'utf8'));
const refusedOf = (role) => (probeRecord().refused ?? []).filter((x) => x.role === role).map((x) => x.model);
mode('notfound');
let r = codex(['probe']);
t('DS-1474 AC1 AC6 a probe answered model not found for every model exits 78, printing no CODEX_OK', [r.status, r.out], [78, '']);
t('DS-1664 AC2 having tried each model the catalog lists, one call each', r.calls, 5);
t('DS-1474 AC2 it names the setting and each role whose model was refused', [fault('finder', 'gpt-6.2-sol').test(r.err), fault('refuter', 'gpt-6.1-sol').test(r.err)], [true, true]);
t('DS-1474 the refusal is recorded as a fault, with each model', [probeRecord().ok, probeRecord().fault, refusedOf('finder'), refusedOf('refuter')], [false, true, ['gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-5.6-sol', 'gpt-6.1-astra', 'gpt-6.1-terra'], ['gpt-6.1-sol', 'gpt-5.6-sol', 'gpt-6.1-astra', 'gpt-6.1-terra']]);
r = codex(['settings']);
t('DS-1474 AC3 settings shows the models not servable', [r.status, r.out], [0, 'finder=gpt-6.2-sol:medium refuter=gpt-6.1-sol:low timeout=2 unservable=finder:gpt-6.2-sol,refuter:gpt-6.1-sol\n']);
t('DS-1474 AC3 and says each as a configuration fault', fault('finder', 'gpt-6.2-sol').test(r.err), true);
const FIXED = config('fixed', '`codex`', '| Codex review | `none` | `finder=gpt-6.2-terra:medium refuter=gpt-6.1-sol:low timeout=2` |');
t('DS-1474 AC3 a role whose model has changed since is not shown', codex(['settings'], { cfg: FIXED }).out, 'finder=gpt-6.2-terra:medium refuter=gpt-6.1-sol:low timeout=2 unservable=refuter:gpt-6.1-sol\n');
// The walk through a longer catalog is proved above: two models are enough to leave no fallback below.
catalog(['gpt-6.2-sol', 'gpt-6.1-sol']);
mode('catalog');
r = codex(['probe']);
t('DS-1474 AC1 AC6 a probe answered not in catalog is the same fault', [r.status, r.out, fault('refuter', 'gpt-6.1-sol').test(r.err)], [78, '', true]);
mode('notaccessible');
rmSync(record, { force: true });
r = codex(['probe']);
t('DS-1535 AC1 a probe answered model not accessible is the same fault, for each role', [r.status, r.out, fault('finder', 'gpt-6.2-sol').test(r.err), fault('refuter', 'gpt-6.1-sol').test(r.err)], [78, '', true, true]);
t('DS-1535 AC1 and the model is recorded as refused', [refusedOf('finder').includes('gpt-6.2-sol'), refusedOf('refuter').includes('gpt-6.1-sol')], [true, true]);
const { modelRefusal, readCatalog, notListed, fallbackModel, REVIEW_ROW } = await import('../desk/bin/codex-catalog.mjs');
const REFUSALS = ['ERROR: unexpected status 404 Not Found: model not found: gpt-x', 'Error: model_not_found', 'error: The model is not in catalog for this account', 'The model gpt-x is not accessible', 'error code: model-not-accessible', '{"code":"model_not_accessible"}'];
t('DS-1535 AC2 every refusal form, old and new, is a refusal', REFUSALS.map(modelRefusal), REFUSALS.map(() => true));
t('DS-1535 AC2 a "not accessible" naming no model is no refusal', [modelRefusal('gh: Resource not accessible by integration (HTTP 403)'), modelRefusal('The workspace is not accessible'), modelRefusal(undefined)], [false, false, false]);
mode('catalog');
rmSync(record, { force: true });
r = codex(['refuter', 'x']);
t('DS-1474 AC4 a refuter call answered not in catalog for every model exits 78 naming the refuter', [r.status, r.out, fault('refuter', 'gpt-6.1-sol').test(r.err), fault('finder', 'gpt-6.2-sol').test(r.err)], [78, '', true, false]);
catalog(['gpt-6.1-sol', 'gpt-6.1-astra']);
const SAME = config('same', '`codex`', '| Codex review | `none` | `finder=gpt-6.1-astra:medium refuter=gpt-6.1-astra:low timeout=2` |');
rmSync(record, { force: true });
r = codex(['probe'], { cfg: SAME });
t('DS-1474 AC2 one model for both roles: one call a model, both roles named', [r.status, r.calls, fault('finder', 'gpt-6.1-astra').test(r.err), fault('refuter', 'gpt-6.1-astra').test(r.err)], [78, 2, true, true]);

// DS-1664: a refused model falls back, the other role's model first, and the review runs cross-vendor on it.
catalog(LISTED_MODELS);
const refuse = (...models) => { writeFileSync(join(T, 'refuse'), models.map((m) => `${m}\n`).join('')); rmSync(join(T, 'models'), { force: true }); };
const tried = () => (existsSync(join(T, 'models')) ? readFileSync(join(T, 'models'), 'utf8').trim().split('\n') : []);
mode('refuse');
refuse('gpt-6.2-sol');
rmSync(record, { force: true });
r = codex(['probe']);
t('DS-1664 AC2 AC4 the finder\'s model refused: the probe runs it again at the refuter\'s model and passes', [r.status, r.out, tried()], [0, 'CODEX_OK\n', ['gpt-6.2-sol', 'gpt-6.1-sol']]);
t('DS-1664 AC1 AC4 saying which model of which role fell back, and to what', [fellBack('finder', 'gpt-6.2-sol', 'gpt-6.1-sol').test(r.err), /config fault/.test(r.err), /finder gpt-6.1-sol at medium · refuter gpt-6.1-sol at low/.test(r.err)], [true, false, true]);
t('DS-1664 the pass is recorded on the fallback, with the refusal', [probeRecord().ok, probeRecord().models, probeRecord().refused, probeRecord().fault], [true, 'finder=gpt-6.1-sol refuter=gpt-6.1-sol', [{ role: 'finder', model: 'gpt-6.2-sol' }], undefined]);
r = codex(['settings']);
t('DS-1664 AC2 settings prints the fallback the finder runs at, and the model it could not serve', [r.out, fellBack('finder', 'gpt-6.2-sol', 'gpt-6.1-sol').test(r.err), /config fault/.test(r.err)], ['finder=gpt-6.1-sol:medium refuter=gpt-6.1-sol:low timeout=2 unservable=finder:gpt-6.2-sol\n', true, false]);
refuse('gpt-6.2-sol');
r = codex(['finder', 'x']);
t('DS-1664 AC2 a finder call starts on the fallback, never calling the refused model', [r.status, r.out, tried()], [0, 'CODEX_OK\n', ['gpt-6.1-sol']]);
r = codex(['probe']);
t('DS-1664 and the pass on the fallback stands for the next probe within the hour', [r.status, r.out, r.calls], [0, 'CODEX_OK\n', 0]);
r = codex(['refuter', 'x']);
t('DS-1474 AC3 a refuter answer does not clear the finder\'s refusal from settings', [r.status, codex(['settings']).out], [0, 'finder=gpt-6.1-sol:medium refuter=gpt-6.1-sol:low timeout=2 unservable=finder:gpt-6.2-sol\n']);
refuse('gpt-6.2-sol', 'gpt-6.1-sol');
rmSync(record, { force: true });
r = codex(['probe']);
t('DS-1664 AC2 with the other role\'s model refused too, both run at the catalog\'s first it serves', [r.status, r.out, tried(), fellBack('finder', 'gpt-6.1-sol', 'gpt-5.6-sol').test(r.err) || fellBack('finder', 'gpt-6.2-sol', 'gpt-5.6-sol').test(r.err), fellBack('refuter', 'gpt-6.1-sol', 'gpt-5.6-sol').test(r.err)], [0, 'CODEX_OK\n', ['gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-5.6-sol'], true, true]);
refuse('gpt-6.2-sol');
rmSync(record, { force: true });
r = codex(['finder', 'x']);
t('DS-1664 AC2 a finder call codex refuses with no probe behind it runs again at its fallback', [r.status, r.out, tried(), fellBack('finder', 'gpt-6.2-sol', 'gpt-6.1-sol').test(r.err)], [0, 'CODEX_OK\n', ['gpt-6.2-sol', 'gpt-6.1-sol'], true]);
t('DS-1664 and records the refusal for the calls after it', refusedOf('finder'), ['gpt-6.2-sol']);
refuse();
writeFileSync(record, JSON.stringify({ ...probeRecord(), ok: true, models: 'finder=gpt-6.1-sol refuter=gpt-6.1-sol', at: new Date(Date.now() - 61 * 60000).toISOString() }));
r = codex(['probe']);
t('DS-1664 a probe over an hour later tries the row\'s own models again', [r.status, tried()], [0, ['gpt-6.2-sol', 'gpt-6.1-sol']]);
t('DS-1474 AC3 and once they pass, settings shows nothing unservable', codex(['settings']).out, 'finder=gpt-6.2-sol:medium refuter=gpt-6.1-sol:low timeout=2\n');
rmSync(record, { force: true });
mode('probe');
codex(['refuter', 'x']);
t('DS-1474 a refuter answer with no probe of this row is no probe pass', codex(['probe']).calls, 2);
mode('fail');
r = codex(['refuter', 'x']);
t('DS-1474 a usage limit is no configuration fault', [r.status, /config fault|model fallback/.test(r.err)], [1, false]);

// DS-1481: every configured model is checked against the Codex login's catalog before any call.
catalog('recorded');
const rec = readCatalog({ CODEX_HOME: join(T, 'codex') });
t('DS-1481 the recorded catalog reads as its models, in priority order', rec.models, ['gpt-reserve', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'codex-auto-review']);
t('DS-1481 a model it lists, and no model, pass', [notListed(rec, 'gpt-5.6-sol', 'x'), notListed(rec, null, 'x')], [null, null]);
const row = (finder, refuter) => ({ finder: { model: finder }, refuter: { model: refuter } });
t('DS-1664 the fallback is the other role\'s model where the catalog lists it, else the catalog\'s first, else none',
  [fallbackModel(rec, row('gpt-x', 'gpt-5.6-luna'), 'finder'), fallbackModel(rec, row('gpt-x', null), 'finder'), fallbackModel(rec, row('gpt-x', 'gpt-y'), 'refuter'),
    fallbackModel(rec, row('gpt-x', 'gpt-5.6-luna'), 'finder', (m) => m !== 'codex-auto-review'), fallbackModel(rec, row('gpt-x', 'gpt-y'), 'finder', () => true)],
  ['gpt-5.6-luna', 'gpt-reserve', 'gpt-reserve', 'codex-auto-review', null]);
const TEMPLATE = config('template', '`codex`', '| Codex review | `none` | `finder=gpt-6.1-sol:medium refuter=gpt-6.1-sol:low timeout=2` |');
mode('probe');
rmSync(record, { force: true });
r = codex(['probe'], { cfg: TEMPLATE });
const UNLISTED = 'model fallback: config §3b Codex review (codex-models) finder model gpt-6.1-sol is not in this Codex login\'s catalog';
const OFFERS = 'which offers gpt-reserve, gpt-5.6-sol, gpt-5.6-terra, gpt-5.6-luna, codex-auto-review';
t('DS-1664 AC2 a probe on a model the catalog omits runs at the catalog\'s first instead, and passes', [r.status, r.calls, r.out, pair('-m')], [0, 1, 'CODEX_OK\n', 'gpt-5.6-sol']);
t('DS-1481 AC1 DS-1664 AC1 naming the row, each role, the model, the models the login offers and the fallback', [r.err.includes(`${UNLISTED} (${CATALOG}), ${OFFERS}, so the finder runs at gpt-5.6-sol`), r.err.includes('refuter model gpt-6.1-sol'), /config fault/.test(r.err)], [true, true, false]);
mode('answer');
r = codex(['finder', 'x'], { cfg: TEMPLATE });
t('DS-1481 AC1 so does a finder call, naming only its own role', [r.status, pair('-m'), r.err.includes(UNLISTED), r.err.includes('refuter model')], [0, 'gpt-5.6-sol', true, false]);
const PARTIAL = config('partial', '`codex`', '| Codex review | `none` | `finder=gpt-6.1-sol:medium refuter=gpt-5.6-terra:low timeout=2` |');
r = codex(['finder', 'x'], { cfg: PARTIAL });
t('DS-2107 a role the catalog omits runs at a model of its family before the other role\'s', [r.status, pair('-m'), pair('-c')], [0, 'gpt-5.6-sol', 'model_reasoning_effort="medium"']);
t('DS-1664 AC2 and settings prints it', codex(['settings'], { cfg: PARTIAL }).out, 'finder=gpt-5.6-sol:medium refuter=gpt-5.6-terra:low timeout=2\n');
const LISTED = config('listed', '`codex`', '| Codex review | `none` | `finder=gpt-5.6-sol:medium refuter=default:low timeout=2` |');
r = codex(['refuter', 'x'], { cfg: LISTED });
t('DS-1481 AC2 a model the catalog lists runs; default pins the verified login model, at the role\'s effort', [r.status, argv().includes('-m'), pair('-c')], [0, true, 'model_reasoning_effort="low"']);
r = codex(['finder', 'x'], { cfg: LISTED });
t('DS-1481 AC2 the listed model is passed on', [r.status, pair('-m')], [0, 'gpt-5.6-sol']);
t('DS-1481 settings prints the verified default model for a role with no model', codex(['settings'], { cfg: LISTED }).out, 'finder=gpt-5.6-sol:medium refuter=gpt-5.6-sol:low timeout=2\n');
catalog(null);
r = codex(['finder', 'x'], { cfg: TEMPLATE });
t('DS-1481 AC3 with the catalog unreadable the seat refuses to start', [r.status, r.calls], [78, 0]);
t('DS-1481 AC3 and says the catalog is unreadable', /model catalog .*models_cache\.json is unreadable \(not found\)/.test(r.err), true);
t('DS-1481 AC3 settings also refuses an unreadable catalog', codex(['settings'], { cfg: TEMPLATE }).status, 78);
writeFileSync(CATALOG, '{"models": []}');
t('DS-1481 AC3 a catalog listing no model is unreadable too', /unreadable \(it lists no models\)/.test(codex(['refuter', 'x'], { cfg: TEMPLATE }).err), true);
mode('notfound');
rmSync(record, { force: true });
r = codex(['probe'], { cfg: TEMPLATE });
t('DS-1664 with the catalog unreadable the probe exits 78 before running any model', [r.status, r.out, r.calls], [78, '', 0]);
catalog('recorded');
const CAT = join(root, 'desk', 'bin', 'codex-catalog.mjs');
const catCli = (args, cfg = TEMPLATE) => spawnSync('node', [CAT, ...args], { env: env(cfg), encoding: 'utf8', timeout: 30000 });
r = catCli(['check']);
t('DS-2107 AC1 the preflight check passes a model the catalog omits where another stands in, naming both', [r.status, r.stdout], [0, `  CODEXCAT ok       (${['finder', 'refuter'].map((role) => `${role} gpt-5.6-sol in place of gpt-6.1-sol, which this login does not list`).join(', ')})\n`]);
catalog(['gpt-reserve', 'codex-auto-review']);
r = catCli(['check']);
catalog('recorded');
t('DS-1481 AC1 and fails it where none can, exit 78, one line per role', [r.status, r.stdout.split('\n').filter(Boolean).map((l) => l.startsWith(`  CODEXCAT ${'FA'}IL     (${REVIEW_ROW.slice(0, 6)}`))], [78, [true, true]]);
r = catCli(['check'], LISTED);
t('DS-1481 AC2 and passes models it lists', [r.status, r.stdout], [0, '  CODEXCAT ok       (finder gpt-5.6-sol, refuter default)\n']);
catalog(null);
r = catCli(['check']);
t('DS-1481 AC3 an unreadable catalog is a configuration fault', [r.status, /CODEXCAT FAIL .*unreadable.*review held/.test(r.stdout)], [78, true]);
catalog('recorded');
t('DS-1481 AC5 default prints the catalog\'s first qualified native model by priority, for /desk-setup', catCli(['default']).stdout, 'gpt-5.6-sol\n');
catalog(null);
r = catCli(['default']);
t('DS-1481 AC5 and nothing where the catalog is unreadable', [r.status, r.stdout], [0, '']);

// The login drops the model the row names. A review call falls back with the codex lever off
// (codex-exec.mjs review) as with it on, to the row's Recommended model first, and says what to record.
const EXEC = join(root, 'desk', 'bin', 'codex-exec.mjs');
const models = (finder, recommended, lever) => config(`dropped-${lever}-${finder}-${recommended}`, `\`${lever}\``,
  `| Codex review | \`finder=${recommended}:medium refuter=${recommended}:low timeout=2\` | \`finder=${finder}:medium refuter=${finder}:low timeout=2\` |`);
const review = (cfg, at = []) => {
  rmSync(join(T, 'calls'), { force: true });
  const x = spawnSync('node', [EXEC, 'review', ...at, 'x'], { env: env(cfg), encoding: 'utf8', timeout: 30000 });
  return { status: x.status, err: x.stderr, ran: existsSync(join(T, 'calls')) ? pair('-m') : null };
};
const standing = { slug: 'acme__widgets', batch: null, stateDir: join(T, 'state'), q: {} };
const listed = () => codexRefusedItems([standing]).map((i) => [i.t.key, i.item.need]);
const DROPPED = 'gpt-5.6-sol';
const said = (from, to) => `record it in the results file: "codex": {"fallback": {"${from}":"${to}"}}`;
catalog(['gpt-6.1-astra', 'gpt-6.1-terra', 'gpt-6.1-sol']);
rmSync(record, { force: true });
mode('answer');
r = review(models(DROPPED, 'gpt-6.1-sol', 'none'));
t('DS-2107 AC1 AC4 lever off: the configured model dropped, the Recommended one listed: the call runs on it', [r.status, r.ran], [0, 'gpt-6.1-sol']);
t('DS-2107 AC1 lever off: and says the swap for the results file', r.err.includes(said(DROPPED, 'gpt-6.1-sol')), true);
t('DS-2107 needs-you lists the swap once, with the models to set the row to', listed().map(([key, need]) => [key, need.includes(`gpt-6.1-sol in place of ${DROPPED}`), need.includes('gpt-6.1-astra, gpt-6.1-terra, gpt-6.1-sol')]), [['codex-stop:model', true, true]]);
review(models('gpt-6.1-sol', 'default', 'none'));
t('DS-2107 and drops it once a call runs on the model the row names', listed(), []);
for (const role of ['finder', 'refuter']) {
  r = codex([role, 'x'], { cfg: models(DROPPED, 'gpt-6.1-terra', 'codex') });
  t(`DS-2107 AC1 lever on: so does the ${role}, before a model of the same family`, [r.status, pair('-m'), r.err.includes(said(DROPPED, 'gpt-6.1-terra'))], [0, 'gpt-6.1-terra', true]);
}
t('DS-2107 lever on: needs-you lists it too', listed().length, 1);
t('DS-2107 a Recommended model that is `default`, or not listed, leaves it to the same family', ['default', 'gpt-6.2-luna'].map((rec) => review(models(DROPPED, rec, 'none')).ran), ['gpt-6.1-sol', 'gpt-6.1-sol']);
t('DS-2107 and with none of that family, to the catalog\'s first', review(models('gpt-5.6-luna', 'default', 'none')).ran, 'gpt-6.1-astra');
t('DS-2107 AC1 a dropped model whose name desk cannot verify falls back too, lever off and on',
  [review(models('gpt-5.5', 'gpt-6.1-sol', 'none')).ran, codex(['finder', 'x'], { cfg: models('gpt-5.5', 'gpt-6.1-sol', 'codex') }).status, pair('-m')], ['gpt-6.1-sol', 0, 'gpt-6.1-sol']);
// Codex can refuse, in these words, a model its catalog still lists.
t('DS-2107 a model not supported with the login\'s account is a refusal', modelRefusal("The 'gpt-5.6-sol' model is not supported when using Codex with a ChatGPT account."), true);
catalog([DROPPED, 'gpt-6.1-sol']);
mode('refuse');
refuse(DROPPED);
r = review(models(DROPPED, 'gpt-6.1-sol', 'none'));
t('DS-2107 lever off: a listed model codex refuses falls back too', [r.status, tried(), r.err.includes(said(DROPPED, 'gpt-6.1-sol'))], [0, [DROPPED, 'gpt-6.1-sol'], true]);
refuse(DROPPED, 'gpt-6.1-sol');
r = review(models(DROPPED, 'gpt-6.1-sol', 'none'));
t('DS-2107 lever off: with every one refused the call fails, each tried once', [r.status, tried()], [1, [DROPPED, 'gpt-6.1-sol']]);
mode('answer');
catalog(['gpt-reserve', 'codex-auto-review']);
r = review(models(DROPPED, 'gpt-6.1-sol', 'none'));
t('DS-2107 AC2 with no model to stand in the call is refused, naming the configured one', [r.status, r.ran, r.err.includes(`the login's catalog does not list ${DROPPED}`)], [78, null, true]);
t('DS-2107 AC3 and needs-you names the models the catalog lists and offers setting the row', listed().map(([key, need]) => [key, need.includes('gpt-reserve, codex-auto-review'), /set config §3b Codex review/i.test(need)]), [['codex-stop:policy', true, true]]);

// A role set to `default` runs at the model the Codex settings name. Where that one is refused, naming a model in
// the row is a way out, so the item offers it, and the review that then names one runs. Settings naming a model desk
// cannot verify hold every call (test_worker_policy.mjs), so there the item says to change them first.
catalog(['gpt-6.1-astra', 'gpt-6.1-sol']);
const TOML = join(T, 'codex', 'config.toml');
const wasToml = readFileSync(TOML, 'utf8');
const REPO = join(T, 'repo');
const repoToml = join(REPO, '.codex', 'config.toml');
mkdirSync(dirname(repoToml), { recursive: true });
spawnSync('git', ['init', '-q', REPO]);
const inRepo = (lever, model) => (lever === 'none' ? review(models(model, 'default', lever), ['--cd', REPO]) : codex(['refuter', '--cd', REPO, 'x'], { cfg: models(model, 'default', lever) }));
for (const [what, own, repos, why] of [
  ['a model the catalog dropped', `model = "${DROPPED}"\n`, '', `the login's catalog does not list ${DROPPED}`],
  ['no model', '', '', "the login's config.toml names no model desk can verify"],
  ['a model desk cannot verify', 'model = "gpt-5.5"\n', '', "unqualified model configuration in the login's config.toml"],
  ['a model the repo sets otherwise', 'model = "gpt-6.1-sol"\n', 'model = "gpt-6.1-astra"\n', "conflicting model configuration in the repo's .codex/config.toml"],
]) {
  writeFileSync(TOML, own);
  writeFileSync(repoToml, repos);
  for (const lever of ['none', 'codex']) {
    r = inRepo(lever, 'default');
    t(`DS-2107 AC3 lever ${lever}: \`default\` with ${what} in the Codex settings: needs-you names the catalog's models and offers the row`,
      [r.status, r.err.includes(why), listed().map(([key, need]) => [key, need.includes("Set config §3b Codex review to gpt-6.1-astra or gpt-6.1-sol (the login's catalog lists gpt-6.1-astra, gpt-6.1-sol)")])], [78, true, [['codex-stop:policy', true]]]);
    const first = listed()[0]?.[1].includes('First change `model`, where the reason says it is, to one desk can verify. Set config');
    t(`DS-2107 AC3 lever ${lever}: and says to change the settings first only where the row alone would not do`, [first, inRepo(lever, 'gpt-6.1-sol').status], own.includes('gpt-5.5') ? [true, 78] : [false, 0]);
    if (first) writeFileSync(TOML, 'model = "gpt-6.1-astra"\n');
    r = inRepo(lever, 'gpt-6.1-sol');
    writeFileSync(TOML, own);
    t(`DS-2107 AC3 lever ${lever}: and a row set to one of them runs on it, dropping the item`, [r.status, pair('-m'), listed()], [0, 'gpt-6.1-sol', []]);
  }
}
const { readNative } = await import('../desk/bin/worker-policy.mjs');
writeFileSync(TOML, `model = "${DROPPED}"\n`);
t('DS-2107 AC3 a coding worker\'s call is not sent to the review row', readNative(join(T, 'codex'), T).refused.fix, 'Start codex once on that login, which reads its catalog again, or name a model it lists');
writeFileSync(TOML, wasToml);

finish('desk-codex models');
