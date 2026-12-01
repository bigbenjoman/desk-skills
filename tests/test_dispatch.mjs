// suite: dispatch (a worker starts a §4 Worker workflows entry, its regex inputs held to their regex)
// layer: L1
// covers: desk/bin/dispatch.mjs
import { parseWorkflowItem, hasRegex, dispatchCall } from '../desk/bin/dispatch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const ROW = ['e2e-manual.yml -f environment=staging -f suite=~all|smoke|@[a-z-]+', 'nightly.yml'];
const dc = (argv, over = {}) => dispatchCall({ argv, items: ROW, repo: 'o/r', defaultBranch: 'main', batchBase: null, allowed: true, ...over });
const args = (c) => (c.args ? c.args.join(' ') : `refused: ${c.refused}`);

// Parsing the row.
const p = parseWorkflowItem(ROW[0]);
t('a literal input parses as a literal', JSON.stringify(p.inputs[0]), '{"key":"environment","literal":"staging"}');
t('a ~ input parses as a regex', p.inputs[1].source, 'all|smoke|@[a-z-]+');
t('hasRegex: an entry with a ~ input', hasRegex(p), true);
t('hasRegex: a literal-only entry', hasRegex(parseWorkflowItem('e2e.yml -f environment=staging')), false);
t('a bare workflow parses with no inputs', JSON.stringify(parseWorkflowItem('nightly.yml')), '{"workflow":"nightly.yml","inputs":[]}');
t('another flag is not an item', /is not/.test(parseWorkflowItem('deploy.yml --ref main').error ?? ''), true);
t('a shell substitution is not a literal', /is not/.test(parseWorkflowItem('smoke.yml -f url=$(id)').error ?? ''), true);
t('a regex that does not compile is named', /input suite a regex that does not compile/.test(parseWorkflowItem('e2e.yml -f suite=~(all').error ?? ''), true);
t('a regex that would close the anchor group early is refused', ['smoke)|(.*', 'staging)|(?:prod'].map((s) => /does not compile/.test(parseWorkflowItem(`e2e.yml -f suite=~${s}`).error ?? '')).join(), 'true,true');
t('an empty regex is refused', /empty regex/.test(parseWorkflowItem('e2e.yml -f suite=~').error ?? ''), true);
t('an input named twice is refused', /twice/.test(parseWorkflowItem('e2e.yml -f a=1 -f a=~2').error ?? ''), true);

// AC1: a listed workflow with a matching value is allowed, on the worker's branch, inputs in row order.
t('AC1 a regex value that matches runs',
  args(dc(['fix/a', 'e2e-manual.yml', '-f', 'suite=@checkout', '-f', 'environment=staging'])),
  'workflow run e2e-manual.yml --repo o/r --ref fix/a -f environment=staging -f suite=@checkout');
t('AC1 each alternative matches', ['all', 'smoke'].map((s) => !!dc(['fix/a', 'e2e-manual.yml', '-f', 'environment=staging', '-f', `suite=${s}`]).args).join(), 'true,true');
t('AC1 a literal-only entry runs with no inputs', args(dc(['fix/a', 'nightly.yml'])), 'workflow run nightly.yml --repo o/r --ref fix/a');

// AC2: a value the regex does not match whole is refused, and so is a changed literal.
const refused = (argv) => dc(argv).refused ?? '';
t('AC2 a value outside the regex is refused', /suite="production" does not match ~all\|smoke/.test(refused(['fix/a', 'e2e-manual.yml', '-f', 'environment=staging', '-f', 'suite=production'])), true);
t('AC2 the regex is anchored at both ends', ['allx', 'xall', 'all smoke', '@Checkout', 'smoke\nall'].map((s) => !!refused(['fix/a', 'e2e-manual.yml', '-f', 'environment=staging', '-f', `suite=${s}`])).join(), 'true,true,true,true,true');
t('AC2 an alternation cannot escape the anchors', !!refused(['fix/a', 'e2e-manual.yml', '-f', 'environment=staging', '-f', 'suite=smoke-and-more']), true);
t('AC2 a changed literal is refused', /environment="production" does not match staging/.test(refused(['fix/a', 'e2e-manual.yml', '-f', 'environment=production', '-f', 'suite=all'])), true);
t('AC2 a missing input is refused', /input environment is missing/.test(refused(['fix/a', 'e2e-manual.yml', '-f', 'suite=all'])), true);
t('AC2 an extra input is refused', /input ref is not listed/.test(refused(['fix/a', 'e2e-manual.yml', '-f', 'environment=staging', '-f', 'suite=all', '-f', 'ref=main'])), true);
t('AC2 an input given twice is refused', /given twice/.test(refused(['fix/a', 'e2e-manual.yml', '-f', 'environment=staging', '-f', 'suite=all', '-f', 'suite=smoke'])), true);
t('AC2 any flag but -f is refused', ['--ref', '-F', '--json', '--repo'].map((f) => /is not -f/.test(refused(['fix/a', 'e2e-manual.yml', f, 'x'])).toString()).join(), 'true,true,true,true');

// AC3: a workflow the row does not list is refused.
t('AC3 an unlisted workflow is refused', /deploy.yml is not in §4 Worker workflows/.test(refused(['fix/a', 'deploy.yml'])), true);
t('AC3 an empty row allows nothing', /is not in/.test(dispatchCall({ argv: ['fix/a', 'nightly.yml'], items: [], repo: 'o/r', defaultBranch: 'main', allowed: true }).refused ?? ''), true);
t('AC3 a malformed entry allows nothing', /is not in/.test(dispatchCall({ argv: ['fix/a', 'deploy.yml'], items: ['deploy.yml --ref main'], repo: 'o/r', defaultBranch: 'main', allowed: true }).refused ?? ''), true);

// Two entries for one workflow: either fits.
const two = { items: ['e2e.yml -f environment=staging', 'e2e.yml -f environment=preview -f pr=~[1-9][0-9]*'] };
t('two entries: the first fits', !!dc(['fix/a', 'e2e.yml', '-f', 'environment=staging'], two).args, true);
t('two entries: the second fits', args(dc(['fix/a', 'e2e.yml', '-f', 'environment=preview', '-f', 'pr=42'], two)), 'workflow run e2e.yml --repo o/r --ref fix/a -f environment=preview -f pr=42');
t('two entries: neither fits, both reasons named', /input pr is not listed; input environment="prod" does not match preview/.test(dc(['fix/a', 'e2e.yml', '-f', 'environment=prod', '-f', 'pr=1'], two).refused ?? ''), true);

// The gates before the row.
t('dispatch not yes is refused', /worker-workflow-dispatch is not yes/.test(dc(['fix/a', 'nightly.yml'], { allowed: false }).refused ?? ''), true);
t('the default branch is refused', /default branch/.test(refused(['main', 'nightly.yml'])), true);
t('the batch base is refused', /batch base/.test(dc(['feat/epic', 'nightly.yml'], { batchBase: 'feat/epic' }).refused ?? ''), true);
t('a branch with .. is refused', /not a branch name/.test(refused(['fix/../main', 'nightly.yml'])), true);
t('no repo is refused', /GitHub repo/.test(dc(['fix/a', 'nightly.yml'], { repo: null }).refused ?? ''), true);
t('a control character in a value is refused', /control character/.test(dispatchCall({ argv: ['fix/a', 'e2e.yml', '-f', 'x=a\u0007'], items: ['e2e.yml -f x=~.*'], repo: 'o/r', defaultBranch: 'main', allowed: true }).refused ?? ''), true);
t('usage with no workflow', /usage/.test(refused(['fix/a'])), true);

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
