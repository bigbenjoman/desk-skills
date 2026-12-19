// suite: preview-bypass (a screenshot script's one way past Vercel's deployment protection, DS-1755)
// layer: L1
// covers: desk/bin/preview-bypass.mjs
// A fake browser context stands in for Playwright's: the helper's whole contract with it is newPage,
// goto, close and cookies. Scratch HOME and config only.
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import {
  dirname,
  join,
} from 'node:path';
import {
  fileURLToPath,
  pathToFileURL,
} from 'node:url';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const throws = async (fn) => { try { await fn(); return null; } catch (e) { return e.message; } };

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const T = mkdtempSync(join(tmpdir(), 'test-preview-bypass.'));
process.on('exit', () => rmSync(T, { recursive: true, force: true }));
for (const k of ['DESK_CONFIG', 'DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_STATE', 'DESK_REPO_DIR', 'DESK_REPO_ROOT', 'DESK_CONFIG_FILE']) delete process.env[k];
process.env.HOME = join(T, 'home');
mkdirSync(join(T, 'home', 'tokens'), { recursive: true });
const TOKEN = 'sEcReT+tok/en';
writeFileSync(join(T, 'home', 'tokens', 'bypass'), `${TOKEN}\n`);
const cfg = (row) => { const p = join(T, `config-${Math.random()}.md`); writeFileSync(p, `## 4. Toolchain\n| Field | Value |\n|---|---|\n${row}\n`); process.env.DESK_CONFIG = p; };
cfg('| Staging bypass token location | `~/tokens/bypass` |');

const { bypassPreview, bypassTokenFile, redact } = await import(pathToFileURL(join(root, 'desk/bin/preview-bypass.mjs')).href);

// fake(cookieAfter, gotoError) -> a context recording what the helper did with it
const fake = ({ cookie = true, error = null } = {}) => {
  const log = { gotos: [], closed: 0, cookieReads: [] };
  let set = false;
  const ctx = {
    log,
    newPage: async () => ({
      goto: async (u) => { log.gotos.push(u); if (error) throw new Error(error(u)); set = cookie; },
      close: async () => { log.closed++; },
    }),
    cookies: async (o) => { log.cookieReads.push(o); return set ? [{ name: '_vercel_jwt', value: 'x' }, { name: 'other', value: 'y' }] : [{ name: 'other', value: 'y' }]; },
  };
  return ctx;
};

const a = fake();
const r = await bypassPreview(a, 'https://app-git-fix.vercel.app/deep/path?q=1');
t('AC3 the token file comes from the config row, ~ expanded', bypassTokenFile(), join(T, 'home', 'tokens', 'bypass'));
t('AC3 one navigation, to the origin, with the token and the set-cookie flag', a.log.gotos.join(' '),
  `https://app-git-fix.vercel.app/?x-vercel-protection-bypass=${encodeURIComponent(TOKEN)}&x-vercel-set-bypass-cookie=true`);
t('AC3 the throwaway page is closed', a.log.closed, 1);
t('AC3 the cookie is read for that origin and reported', JSON.stringify([r, a.log.cookieReads]), JSON.stringify([{ origin: 'https://app-git-fix.vercel.app', cookie: true }, ['https://app-git-fix.vercel.app']]));

const b = fake({ cookie: false });
t('AC3 no bypass cookie set reads as cookie: false', (await bypassPreview(b, 'https://x.vercel.app')).cookie, false);

const c = fake({ error: (u) => `page.goto: net::ERR_NAME_NOT_RESOLVED at ${u}\nCall log:\n  - navigating to "${u}"` });
const msg = await throws(() => bypassPreview(c, 'https://nope.vercel.app'));
t('AC3 a failed navigation throws without the token, encoded or not', !!msg && !msg.includes(TOKEN) && !msg.includes(encodeURIComponent(TOKEN)) && msg.includes('<bypass token>'), true);
t('AC3 and still closes the page', c.log.closed, 1);
t('redact replaces every spelling', redact(`a ${TOKEN} b ${encodeURIComponent(TOKEN)}`, TOKEN), 'a <bypass token> b <bypass token>');

t('an explicit tokenFile wins over the row', (await bypassPreview(fake(), 'https://x.vercel.app', { tokenFile: '~/tokens/bypass' })).cookie, true);
writeFileSync(join(T, 'home', 'tokens', 'empty'), '\n');
t('an empty token file throws', /is empty/.test(await throws(() => bypassPreview(fake(), 'https://x.vercel.app', { tokenFile: '~/tokens/empty' }))), true);
const missing = await throws(() => bypassPreview(fake(), 'https://x.vercel.app', { tokenFile: '~/tokens/none' }));
t('a missing token file throws naming the file, not its contents', /cannot read the bypass token file .*tokens\/none/.test(missing ?? ''), true);

cfg('| Staging bypass token location | `none` |');
const unset = fake();
t('AC3 the row none throws naming the row, before any navigation', /Staging bypass token location.*unset/.test(await throws(() => bypassPreview(unset, 'https://x.vercel.app')) ?? '') && unset.log.gotos.length === 0, true);

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
