// suite: desk-design (save a canvas, source.json, README, check, render)
// layer: L2
// desk-design.mjs on a fixture snapshot: write records source.json and a README with the
// ticket-to-board table; save copies canvas.json, the boards and the local files they reference into
// the Design canvases directory, once per artifact; status sees a newer version; check reports a
// Claude Design link with no saved copy. Scratch git repos only.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync, statSync, symlinkSync, utimesSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { save, status, checkTicket, designFact, copiesOf, linkedArtifacts, collect, parseBoards, references, blobIds, writeRecord, canonicalUrl, mergeSource, readme, renderPlan, parseWidths, renderedScreens, NOT_DRAWN, screenNames, render, importExport, loads, callsHome, unbound, storyEntries, matchStories, widthSuffix, compare, applyCrops, kindOfFiles, uploadEstimate, estimateLines, attachScreens, sharingLine, serve, publish, fetchDesignRefs, designsOnRefs, publishedDesigns, unpackDesign, unshadowDesigns, unpackTree, readCopies, refsFor, prepare, renderUnderLock, restoreBinaries, fillCopy } from '../desk/bin/desk-design.mjs';
import { publishedLinks } from '../desk/bin/pass/start-cloud.mjs';
import { designStep } from '../desk/bin/cloud-worker.mjs';
import { designGap, designPark } from '../desk/bin/batch-state.mjs';
import { lintTicket } from '../desk/bin/ticket-lint.mjs';
import { findPlaywright, importPlaywright } from '../desk/bin/find-playwright.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const throws = (fn) => { try { fn(); return 'no error'; } catch (e) { return `${e.code}:${e.message.split('\n')[0]}`; } };
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'desk-design.mjs');
const T = scratch('desk-design-');
const put = (p, s) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, s); };
const read = (p) => readFileSync(p, 'utf8');
const json = (p) => JSON.parse(read(p));
const URL1 = 'https://claude.ai/design/p/abc123';

// A snapshot as the Artifact tool writes it: project/ with the canvas, two boards, the runtime,
// a stylesheet and a font it loads, plus a Google font that needs the network.
function snapshot(dir, { version = '7', font = true } = {}) {
  put(join(dir, 'project/canvas.json'), JSON.stringify({ title: 'Admin console', boards: [
    { id: 'b1', title: 'Admin 390', width: 390, file: 'admin-390.dc.html' },
    { id: 'b2', title: 'Admin 1280', width: 1280, file: 'admin-1280.dc.html' },
  ] }));
  put(join(dir, 'project/admin-390.dc.html'), `<script src="support.js"></script><link rel="stylesheet" href="./styles/fonts.css">
<link href="https://fonts.googleapis.com/css2?family=Inter" rel="stylesheet"><img src="data:image/png;base64,AA"><a href="#top">v${version}</a>`);
  put(join(dir, 'project/admin-1280.dc.html'), '<script src="support.js"></script><dc-import src="admin-390.dc.html"></dc-import>');
  put(join(dir, 'project/support.js'), 'window.dc = {};');
  put(join(dir, 'project/styles/fonts.css'), "@font-face { src: url('../fonts/Inter.woff2?v=1') format('woff2'); }");
  if (font) put(join(dir, 'project/fonts/Inter.woff2'), 'FONT');
  put(join(dir, 'project/unrelated.txt'), 'not referenced');
  return dir;
}
const repo = (name) => {
  const r = join(T, name);
  mkdirSync(r, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', r]);
  return r;
};
const DIR = 'docs/design';

// ---- parsing ----
t('parseBoards reads names and widths', parseBoards(json(join(snapshot(join(T, 's0')), 'project/canvas.json'))).map((b) => `${b.name}@${b.width}`).join(' '), 'Admin 390@390 Admin 1280@1280');
const c0 = collect(join(T, 's0'));
t('collect: canvas, boards, runtime, stylesheet, the font it loads and every other file', c0.files.join(' '),
  'project/admin-1280.dc.html project/admin-390.dc.html project/canvas.json project/fonts/Inter.woff2 project/styles/fonts.css project/support.js project/unrelated.txt');
t('collect: a remote font is reported, not copied', c0.remote.join(' '), 'https://fonts.googleapis.com/css2?family=Inter');
t('collect: nothing missing', c0.missing.length, 0);
t('canonicalUrl ignores a trailing slash, fragment and host case', canonicalUrl('https://Claude.ai/design/p/abc123/#x'), URL1);

// ---- a canvas.json v3 snapshot ----
// Boards keyed by file name and sized w/h, {{…}} bindings in src, images as /_blob/<id> in an
// attribute and in a script string, and the runtime as artifact-type/dc-runtime.js, not support.js.
const B1 = '0123456789abcdef0123456789abcdef';
const B2 = 'fedcba9876543210fedcba9876543210';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function snapshotV3(dir, { second = true } = {}) {
  put(join(dir, 'project/canvas.json'), JSON.stringify({ version: 3, boards: {
    'A-Home.dc.html': { x: 0, y: 1400, w: 1440, h: 3400, title: 'Home' },
    'Landscape.dc.html': { x: 1500, y: 0, w: 390, h: 844 },
  }, notes: [{ x: 0, y: 0, w: 300, h: 120, title: 'A sticky note, not a board' }] }));
  put(join(dir, 'project/A-Home.dc.html'), `<script src="./support.js"></script><img src="{{janeSrc}}" alt=""><img src="/_blob/${B1}">`);
  put(join(dir, 'project/Landscape.dc.html'), `<script src="./support.js"></script><img src='{{s.src}}'><script>const items = [{ src: '/_blob/${B2}' }];</script>`);
  put(join(dir, 'artifact-type/dc-runtime.js'), 'window.dc = { runtime: true };');
  put(join(dir, `assets/${B1}`), PNG);
  if (second) put(join(dir, `_blob/${B2}.jpg`), 'JPEG');
  return dir;
}
const v3 = snapshotV3(join(T, 'v3'));
t('v3 parseBoards: boards keyed by file, sized by w', parseBoards(json(join(v3, 'project/canvas.json'))).map((x) => `${x.name}@${x.width}:${x.file}`).join(' '), 'Home@1440:A-Home.dc.html Landscape@390:Landscape.dc.html');
t('references: a {{…}} binding names no file', references(`<img src="{{janeSrc}}"><img src='{{ s.src }}'><a href="x.html">`).join(' '), 'x.html');
t('references: each srcset and imagesrcset candidate names a file', references(`<img srcset="a.png 1x, b%20c.png 2x"><link rel="preload" imagesrcset='d.png 100w'>`).join(' '), 'a.png b%20c.png d.png');
t('references: a <dc-import> prop names no file', references(`<dc-import name="BdValue" src="sstl.co.uk/about-us" label="a > b"></dc-import><img src="x.png">`).join(' '), 'x.png');
t('blobIds: an id in a script string', blobIds(`const items = [{ src: '/_blob/${B2}' }]`).join(' '), B2);
const cv3 = collect(v3);
t('v3 collect: no binding reported missing', cv3.missing.join(' | '), '');
t('v3 collect: assets and support.js saved beside the boards', cv3.files.join(' '),
  `project/A-Home.dc.html project/Landscape.dc.html project/assets/${B1}.png project/assets/${B2}.jpg project/canvas.json project/support.js`);
t('v3 collect: support.js comes from dc-runtime.js', cv3.copyFrom['project/support.js'], 'artifact-type/dc-runtime.js');
t('v3 collect: a /_blob/ path is not a remote or repo-root file', cv3.remote.length, 0);
const rv3 = repo('rv3');
const sv3 = save(v3, { root: rv3, dir: DIR, tickets: [{ key: 'PM-3', boards: [] }], epic: 'PM-2', url: URL1, version: '1' });
const dv3 = join(rv3, DIR, 'PM-2/project');
t('v3 save: the attribute points at the saved asset', read(join(dv3, 'A-Home.dc.html')).includes(`<img src="assets/${B1}.png">`), true);
t('v3 save: the script string points at the saved asset', read(join(dv3, 'Landscape.dc.html')).includes(`src: 'assets/${B2}.jpg'`), true);
t('v3 save: no /_blob/ reference is left', [read(join(dv3, 'A-Home.dc.html')), read(join(dv3, 'Landscape.dc.html'))].some((s) => s.includes('/_blob/')), false);
t('v3 save: the assets are on disk', readFileSync(join(dv3, `assets/${B1}.png`)).equals(PNG) && read(join(dv3, `assets/${B2}.jpg`)) === 'JPEG', true);
t('v3 save: support.js is the runtime', read(join(dv3, 'support.js')), 'window.dc = { runtime: true };');
t('v3 save: bindings are kept as written', read(join(dv3, 'A-Home.dc.html')).includes('src="{{janeSrc}}"'), true);

// DS-382 AC1: a font the boards load from the asset store, saved with no extension, is saved as the
// font type its bytes say, beside support.js, and the board loads it by relative path.
const B3 = 'aaaabbbbccccddddeeeeffff00001111';
const sf = join(T, 'sf');
put(join(sf, 'project/canvas.json'), JSON.stringify({ boards: [{ title: 'Kit', width: 1440, file: 'Kit.dc.html' }] }));
put(join(sf, 'project/Kit.dc.html'), `<script src="./support.js"></script><style>@font-face { font-family: K; src: url("/_blob/${B3}") format("woff2"); }</style><main>Kit</main>`);
put(join(sf, 'artifact-type/dc-runtime.js'), 'window.dc = {};');
put(join(sf, `_blob/${B3}`), Buffer.concat([Buffer.from('wOF2'), Buffer.alloc(16)]));
const rf = repo('rf-font');
const sfd = join(rf, save(sf, { root: rf, dir: DIR, tickets: [{ key: 'KAN-1280', boards: [] }], url: URL1, version: '1' }).path, 'project');
t('DS-382 AC1 save: support.js beside the boards', existsSync(join(sfd, 'support.js')), true);
t('DS-382 AC1 save: the font is saved as .woff2', existsSync(join(sfd, `assets/${B3}.woff2`)), true);
t('DS-382 AC1 save: the board loads it by relative path', read(join(sfd, 'Kit.dc.html')).includes(`url("assets/${B3}.woff2")`), true);

// A stylesheet asset is read as a board is: the assets and files it loads are saved, and its
// links point at them relative to where it is saved. One snapshot names the stylesheet by its type,
// the other only by its id.
const CSS_ID = 'c5500000000000000000000000000001'; const FONT_ID = 'f0170000000000000000000000000002'; const CSS2_ID = 'c5500000000000000000000000000003';
function cssSnapshot(dir, { ext = '.css', font = true } = {}) {
  put(join(dir, 'project/canvas.json'), JSON.stringify({ boards: [{ title: 'Kit', width: 390, file: 'Kit.dc.html' }] }));
  put(join(dir, 'project/Kit.dc.html'), `<!doctype html><link rel="stylesheet" href="/_blob/${CSS_ID}"><main style="height:300px;font-family:K">Kit</main>`);
  put(join(dir, `_blob/${CSS_ID}${ext}`), `/* kit */\n@import "/_blob/${CSS2_ID}";\n@font-face { font-family: K; src: url(/_blob/${FONT_ID}) format("woff2"); }\nmain { background: url('img/dot.svg?v=1#a') }\nbody { background: url(data:image/gif;base64,AA) }`);
  put(join(dir, `_blob/${CSS2_ID}${ext}`), 'main { color: rgb(1, 2, 3) }');
  put(join(dir, '_blob/img/dot.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>');
  if (font) put(join(dir, `_blob/${FONT_ID}`), Buffer.concat([Buffer.from('wOF2'), Buffer.alloc(16)]));
  return dir;
}
const cssSaved = [];
for (const [name, ext] of [['typed', '.css'], ['untyped', '']]) {
  const r = repo(`css-${name}`);
  const s = save(cssSnapshot(join(T, `css-snap-${name}`), { ext }), { root: r, dir: DIR, tickets: [{ key: 'DS-2070', boards: [] }], url: URL1, version: '1' });
  const at = join(r, s.path);
  cssSaved.push({ name, at });
  const css = read(join(at, `project/assets/${CSS_ID}.css`));
  t(`DS-2070 AC1 save (${name}): the stylesheet, what it imports and its font are saved together`, s.files.join(' '),
    `_blob/img/dot.svg project/Kit.dc.html project/assets/${CSS_ID}.css project/assets/${CSS2_ID}.css project/assets/${FONT_ID}.woff2 project/canvas.json`);
  t(`DS-2070 AC1 save (${name}): its asset links are relative to it`, css.includes(`url(${FONT_ID}.woff2)`) && css.includes(`@import "${CSS2_ID}.css"`) && !css.includes('/_blob/'.concat(FONT_ID)), true);
  t(`DS-2070 AC1 save (${name}): so is a file it names by path, and a data: URL is left alone`, css.includes('url("../../_blob/img/dot.svg?v=1#a")') && css.includes('url(data:image/gif;base64,AA)'), true);
  t(`DS-2070 AC1 save (${name}): the saved folder reads back with nothing missing`, collect(at).missing.join(' | '), '');
}
const cssShort = repo('css-short');
const noFont = (() => { try { save(cssSnapshot(join(T, 'css-snap-short'), { font: false }), { root: cssShort, dir: DIR, tickets: [{ key: 'DS-2070', boards: [] }], url: URL1, version: '1' }); return 'no error'; } catch (e) { return `${e.code}:${e.message}`; } })();
t('DS-2070 AC2 save: a font the stylesheet loads and the snapshot lacks refuses the save, naming its id', noFont.startsWith('4:not saved') && noFont.includes(`missing: asset ${FONT_ID} (from _blob/${CSS_ID}.css`), true);
t('DS-2070 AC2 save: and nothing is written', existsSync(join(cssShort, DIR)), false);
// An asset saved with no extension is a stylesheet when a <link> or @import loads it as one, whatever
// it opens with, and otherwise only when its text opens as no script can.
const savedAs = (page) => (text) => {
  const d = join(T, 'sniff');
  rmSync(d, { recursive: true, force: true });
  put(join(d, 'index.html'), page);
  put(join(d, `_blob/${B1}`), text);
  const c = collect(d);
  return { ext: c.blobs[B1].replace(`assets/${B1}`, '') || '-', missing: c.missing.join(' ') };
};
const exts = (page, texts) => texts.map((x) => savedAs(page)(x).ext).join(' ');
const FACE = `@font-face { font-family: K; src: url(/_blob/${FONT_ID}) }`;
const OPENINGS = [':root, [data-theme="light"] { --a: 1px }', '[data-theme=dark] { --a: 1px }', '@page { margin: 0 }', '@counter-style x { system: cyclic }', 'a:not(.b) { color: red }', 'input[type="text"] { color: red }', 'main { /* base */ color: red }', 'main {}', '.a { background: url("data:image/svg+xml,<svg/>") }'];
for (const [how, page] of [['a <link>', `<link href='/_blob/${B1}' rel="preload stylesheet">`], ['an @import', `<style>@import url("/_blob/${B1}");</style>`]]) {
  t(`DS-2070 AC2 collect: a font missing from a stylesheet ${how} loads is named, whatever the stylesheet opens with`,
    OPENINGS.filter((o) => { const r = savedAs(page)(`${o}\n${FACE}`); return r.ext !== '.css' || !r.missing.includes(`asset ${FONT_ID}`); }).join(' | '), '');
}
const BY_SCRIPT = `<script>load('/_blob/${B1}')</script>`;
const RULES = [...OPENINGS, '*{margin:0}', 'html, body { margin: 0 }', 'h1, h2 > a { color: red }', 'li:is(:not(.a), .b)::before { color: red }', '.a { .b { color: red } }', '\ufeff/* a */ @media print { a { b: c } }'];
t('DS-2070 AC2 collect: so is one missing from a stylesheet only a script names',
  RULES.filter((o) => { const r = savedAs(BY_SCRIPT)(`${o}\n${FACE}`); return r.ext !== '.css' || !r.missing.includes(`asset ${FONT_ID}`); }).join(' | '), '');
const NAMES = ['.w-1\\/2{width:50%}', '.é{color:red}', '.日本, .🎉 { color: red }', '.hover\\:a\\[1\\]:hover { color: red }', '.\\31 0 { color: red }', 'a:not(.b\\)) { color: red }', '[title="a]b"] { color: red }', "a:is([title='(']) { color: red }", ':root{--w-1\\/2:50%}', ':root { --é: 1px }', 'do\\:a { color: red }', '/* it\'s */ .a\\.b { color: red }'];
t('DS-2070 AC2 collect: and one whose first rule holds an escaped character, one past ASCII, or a bracket in a string',
  NAMES.filter((o) => { const r = savedAs(BY_SCRIPT)(`${o}\n${FACE}`); return r.ext !== '.css' || !r.missing.includes(`asset ${FONT_ID}`); }).join(' | '), '');
const long = Date.now();
t('DS-2070 save: long text that is no stylesheet is told apart at once', `${exts(BY_SCRIPT, ['key:value\n'.repeat(5000), `a {${'/* x */'.repeat(5000)} 1`, 'é\\/'.repeat(50000), `a:not(${'\\('.repeat(50000)}`, '"\\"'.repeat(50000)])} ${Date.now() - long < 5000}`, '- - - - - true');
// The page names in a script a stylesheet that only another stylesheet imports, and reads it first.
const order = join(T, 'css-order');
put(join(order, 'index.html'), `<script>load('/_blob/${CSS2_ID}')</script><link rel="stylesheet" href="/_blob/${CSS_ID}">`);
put(join(order, `_blob/${CSS_ID}`), `@import "/_blob/${CSS2_ID}";`);
put(join(order, `_blob/${CSS2_ID}`), `é { color: red }\n${FACE}`);
const ordered = collect(order);
t('DS-2070 AC2 collect: a stylesheet named in a script before the one importing it is still read', `${ordered.blobs[CSS2_ID]} ${ordered.missing.join(' ').includes(`asset ${FONT_ID}`)}`, `assets/${CSS2_ID}.css true`);
const NOT_CSS = ['x={a:1}', 'module.exports = {a: 1}', '[a]={b:1}', 'class A { b: 1 }', 'do{a:b()}while(c)','window.dc = { a: 1 };', 'export default{name:"x"}', 'import{a}from"b"', 'const {useState: s} = React;', 'let{a:b}=x', 'var{a:b}=window', 'a:{b:1}', 'body.style = {a: 1}', 'f({a:1})', '{"a": {"b": 1}}', '[{"a": 1}]', '# Notes', '* a list {x}', '', '"use strict"\nclass A { b: 1 }', 'é={a:1}', 'é:{b:1}', "f('é', {a: 1})", 'const é = {a: 1}', '/\\/é/.x = {a: 1}', Buffer.from([0xff, 0xfe, 0x7b, 0x61, 0x3a, 0x31, 0x7d])];
t('DS-2070 AC3 save: a script, data or other text keeps no extension', exts(BY_SCRIPT, NOT_CSS), NOT_CSS.map(() => '-').join(' '));
t('DS-2070 AC3 save: so does a script a page loads beside a stylesheet', exts(`<link rel="stylesheet" href="a.css"><script type="module" src="/_blob/${B1}"></script>`, ['const {useState: s} = React;']), '-');
// Completing a copy that lacks the stylesheet writes it once, under the name the board loads.
const cssCopy = cssSnapshot(join(T, 'css-copy'), { ext: '' });
rmSync(join(cssCopy, `_blob/${CSS_ID}`));
t('DS-2070 fillCopy: a stylesheet the copy lacks is written as .css, whatever it opens with', fillCopy(cssCopy, { assets: { [CSS_ID]: Buffer.from(`main {}\n${FACE}`) } }).join(' '), `project/assets/${CSS_ID}.css project/assets/${FONT_ID}.woff2`);
t('DS-2070 fillCopy: and its font link points at the saved font', read(join(cssCopy, `project/assets/${CSS_ID}.css`)).includes(`url(${FONT_ID}.woff2)`), true);

// DS-382 AC2: the design tool's host is claude.ai, or the artifact URL's host; nothing else is.
t('DS-382 AC2 callsHome: claude.ai and its subdomains', [callsHome('https://claude.ai/_blob/x', null), callsHome('https://cdn.claude.ai/x.js', null)].join(' '), 'true true');
t('render: an unfilled binding names no file', [unbound('http://127.0.0.1:5/project/%7B%7Blogo%7D%7D'), unbound('http://127.0.0.1:5/project/{{r.logo}}'), unbound('http://127.0.0.1:5/project/img/a.png'), unbound('%E0%A4%A')].join(' '), 'true true false false');
t('DS-382 AC2 callsHome: the artifact host', callsHome('https://design.example.com/x', 'https://design.example.com/p/1'), true);
t('DS-382 AC2 callsHome: the local server and other hosts are not', [callsHome('http://127.0.0.1:5000/a.css', URL1), callsHome('https://fonts.googleapis.com/css2', URL1), callsHome('https://notclaude.ai/x', URL1)].join(' '), 'false false false');

// DS-382 AC4/AC5: a board's story by id, title and name, or title alone; docs pages are not stories.
const STORIES = storyEntries({ v: 5, entries: {
  'checkout-ordersummary--empty': { id: 'checkout-ordersummary--empty', title: 'Checkout/OrderSummary', name: 'Empty', type: 'story' },
  'checkout-ordersummary--default': { id: 'checkout-ordersummary--default', title: 'Checkout/OrderSummary', name: 'Default', type: 'story' },
  'checkout-ordersummary--docs': { id: 'checkout-ordersummary--docs', title: 'Checkout/OrderSummary', name: 'Docs', type: 'docs' },
  'press-kit-hero--wide': { id: 'press-kit-hero--wide', title: 'Press kit/Hero', name: 'Wide', type: 'story' },
} });
t('DS-382 storyEntries: docs pages left out', STORIES.length, 3);
t('DS-382 storyEntries: Storybook 6 stories.json too', storyEntries({ v: 3, stories: { 'a--b': { id: 'a--b', kind: 'A', name: 'B' } } }).map((s) => `${s.id}:${s.title}/${s.name}`).join(' '), 'a--b:A/B');
const matched = matchStories([{ name: 'Order summary' }, { name: 'Order summary / Empty' }, { name: 'Hero wide' }, { name: 'Footer' }], STORIES);
t('DS-382 AC4 matchStories: a title match takes the Default story', `${matched[0].story.id} ${matched[0].by}`, 'checkout-ordersummary--default title');
t('DS-382 AC4 matchStories: title and name pick the story', `${matched[1].story.id} ${matched[1].by}`, 'checkout-ordersummary--empty story');
t('DS-382 AC4 matchStories: the title\'s last segment and the name', matched[2].story?.id, 'press-kit-hero--wide');
t('DS-382 AC5 matchStories: a board no story matches', `${matched[3].story} ${matched[3].by}`, 'null null');
// DS-1478: a per-width board's name ends in its width; the name without it finds the story.
t('DS-1478 widthSuffix: a separator then a number', ['Hero 390', 'Hero-1440', 'Hero_768', 'Hero @ 1024px', 'Hero 2 390'].map((n) => { const w = widthSuffix(n); return `${w.base}:${w.width}`; }).join(' '), 'Hero:390 Hero:1440 Hero:768 Hero:1024 Hero 2:390');
t('DS-1478 widthSuffix: none without a separator, a number or a name before it', ['Hero1440', 'Hero', '390', '- 390'].map((n) => String(widthSuffix(n))).join(' '), 'null null null null');
const perWidth = matchStories([['Order summary 390', 390], ['Order summary-768', 768], ['Order summary @ 1024px', 1024], ['Order summary_1440', 1440], ['Order summary', 390], ['Footer 390', 390]].map(([name, width]) => ({ name, width })), STORIES);
t('DS-1478 AC1 matchStories: each per-width board finds its story', perWidth.slice(0, 4).map((m) => m.story?.id).join(' '),
  'checkout-ordersummary--default checkout-ordersummary--default checkout-ordersummary--default checkout-ordersummary--default');
t('DS-1478 AC4 matchStories: an unsuffixed board matches as before', `${perWidth[4].story.id} ${perWidth[4].by}`, 'checkout-ordersummary--default title');
t('DS-1478 matchStories: a suffixed board with no story under either name', `${perWidth[5].story} ${perWidth[5].by}`, 'null null');
const STEP = storyEntries({ entries: { 'step--default': { id: 'step--default', title: 'Step', name: 'Default' } } });
t('DS-1478 matchStories: a trailing number that is not the board\'s width is part of its name', matchStories([{ name: 'Step 2', width: 390 }, { name: 'Card 0', width: 390 }, { name: 'Step 390', width: 390 }], STEP).map((m) => String(m.story?.id ?? null)).join(' '), 'null null step--default');
t('DS-1478 matchStories: the full name wins over the name without its width', matchStories([{ name: 'Step 2', width: 390 }], storyEntries({ entries: { 'step-2--default': { id: 'step-2--default', title: 'Step 2', name: 'Default' }, 'step--default': { id: 'step--default', title: 'Step', name: 'Default' } } }))[0].story.id, 'step-2--default');
t('v3 save: README lists every board', read(join(rv3, DIR, 'PM-2/README.md')).includes('| Landscape | 390px | project/Landscape.dc.html |'), true);
// Nothing loads from another host, so the boards render offline.
t('DS-658 AC3 save: README says a canvas loading nothing remote renders offline', read(join(rv3, DIR, 'PM-2/README.md')).includes('Open any board\'s HTML from `project/`: it renders offline with the files saved beside it.'), true);
t('v3 save: source.json records the saved paths', JSON.stringify(sv3.files), JSON.stringify(cv3.files));
t('v3 save: the saved folder reads back with nothing missing', collect(join(rv3, DIR, 'PM-2')).missing.length, 0);
const rv3m = repo('rv3m');
const noB2 = (() => { try { save(snapshotV3(join(T, 'v3m'), { second: false }), { root: rv3m, dir: DIR, tickets: [{ key: 'PM-3', boards: [] }], url: URL1, version: '1' }); return 'no error'; } catch (e) { return `${e.code}:${e.message}`; } })();
t('v3 save: a missing asset exits 4', noB2.startsWith('4:not saved'), true);
t('v3 save: and names the asset id', noB2.includes(`missing: asset ${B2} (from project/Landscape.dc.html`), true);
t('v3 save: nothing written when an asset is missing', existsSync(join(rv3m, DIR)), false);

// ---- write (source.json and README from a folder) ----
const w = snapshot(join(T, 'w'));
writeRecord(w, { url: URL1, version: '7', fetched_at: '2026-10-17T10:00:00Z', dir: 'DS-50', tickets: [{ key: 'DS-51', boards: ['Admin 1280'] }, { key: 'DS-52', boards: [] }], boards: parseBoards(json(join(w, 'project/canvas.json'))) });
const ws = json(join(w, 'source.json'));
t('write: source.json url, version, fetched-at', `${ws.url} ${ws.version} ${ws.fetched_at}`, `${URL1} 7 2026-10-17T10:00:00Z`);
t('write: source.json ticket keys', ws.tickets.map((x) => x.key).join(' '), 'DS-51 DS-52');
const wr = read(join(w, 'README.md'));
t('write: README maps a ticket to its boards', wr.includes('| DS-51 | Admin 1280 (1280px) |'), true);
t('write: README gives a ticket with no boards every board', wr.includes('| DS-52 | Admin 390 (390px), Admin 1280 (1280px) |'), true);
t('write: README names the artifact URL', wr.includes(URL1), true);
t('write: a different URL in the same folder is refused', throws(() => writeRecord(w, { url: 'https://claude.ai/design/p/other', version: '1', fetched_at: 'x', tickets: [] })).startsWith('2:this folder already holds'), true);

// ---- save ----
const r1 = repo('r1');
const s1 = snapshot(join(T, 's1'));
const a = save(s1, { root: r1, dir: DIR, tickets: [{ key: 'DS-51', boards: [] }], epic: 'DS-50', url: URL1, version: '7', now: '2026-10-17T11:00:00Z' });
t('save: under the epic', a.path, 'docs/design/DS-50/');
t('save: the font is on disk', read(join(r1, DIR, 'DS-50/project/fonts/Inter.woff2')), 'FONT');
t('save: support.js is on disk', existsSync(join(r1, DIR, 'DS-50/project/support.js')), true);
t('AC1 save: a file no board references is kept too', read(join(r1, DIR, 'DS-50/project/unrelated.txt')), 'not referenced');
t('save: source.json records the files', json(join(r1, DIR, 'DS-50/source.json')).files.length, 7);
t('save: README written', read(join(r1, DIR, 'DS-50/README.md')).includes('| DS-51 |'), true);

// AC1/AC2 and the keep rule: every non-image file and every image a board loads is kept, at
// any size; a png, jpg or webp is dropped only when a source.json lists it as rendered, or it sits under
// screens/, png/ or screenshots/ and no text file names it.
const rKeep = repo('rKeep');
const sKeep = snapshot(join(T, 'sKeep'));
const bigLogo = Buffer.alloc(3 * 1024 * 1024, 7); bigLogo.write('\x89PNG', 0, 'latin1');
put(join(sKeep, 'project/admin-1280.dc.html'), '<script src="support.js"></script><img src="img/logo.png"><img src="screens/loaded.png"><img srcset="screens/Wide%20hero.png 2x, x.png 1x" src="x.png">');
put(join(sKeep, 'project/x.png'), 'PNG');
put(join(sKeep, 'project/screens/Wide hero.png'), 'PNG');
put(join(sKeep, 'project/screenshots/Named shot.png'), 'PNG');
put(join(sKeep, 'project/notes.txt'), 'See screenshots/Named%20shot.png.');
put(join(sKeep, 'project/img/logo.png'), bigLogo);
put(join(sKeep, 'project/screens/loaded.png'), 'PNG');
put(join(sKeep, 'project/icons/loose.png'), 'PNG');
put(join(sKeep, 'project/png/hero.png'), 'PNG');
put(join(sKeep, 'project/spec.md'), 'The hero is png/hero.png.');
put(join(sKeep, 'project/deck-data.json'), '{"a":1}');
put(join(sKeep, 'project/app.js'), 'go();');
put(join(sKeep, 'project/png/admin@390.png'), 'PNG');
put(join(sKeep, 'project/screenshots/admin.webp'), 'WEBP');
put(join(sKeep, 'project/boards/PNG/admin.jpg'), 'JPG');
put(join(sKeep, 'project/listed.png'), 'PNG');
put(join(sKeep, 'project/logo.gif'), 'GIF');
put(join(sKeep, 'source.json'), JSON.stringify({ url: URL1, version: '7', screens: { images: [{ file: 'project/listed.png' }, { file: 'project/screens/loaded.png' }] } }));
const kept = save(sKeep, { root: rKeep, dir: DIR, tickets: [{ key: 'DS-90', boards: [] }] });
const dKeep = join(rKeep, DIR, 'DS-90');
t('AC2 save: an image a board loads is kept, at any size', readFileSync(join(dKeep, 'project/img/logo.png')).length, bigLogo.length);
t('AC2 save: an image a board loads is kept even where a source.json lists it as rendered', existsSync(join(dKeep, 'project/screens/loaded.png')), true);
t('AC1 save: every non-image file is kept', ['spec.md', 'deck-data.json', 'app.js', 'unrelated.txt'].every((f) => existsSync(join(dKeep, 'project', f))), true);
t('AC1 save: an image outside screens/, png/ and screenshots/ is kept, and a gif anywhere', `${existsSync(join(dKeep, 'project/icons/loose.png'))} ${existsSync(join(dKeep, 'project/logo.gif'))}`, 'true true');
t('AC1 save: an image under png/ a text file names is kept', existsSync(join(dKeep, 'project/png/hero.png')), true);
t('AC2 save: an image a board loads through srcset, URL-encoded, is kept', existsSync(join(dKeep, 'project/screens/Wide hero.png')), true);
t('AC1 save: an image under screenshots/ a text file names URL-encoded is kept', existsSync(join(dKeep, 'project/screenshots/Named shot.png')), true);
t('AC1 save: the rendered screenshots are dropped and listed', kept.dropped.join(' '), 'project/boards/PNG/admin.jpg project/listed.png project/png/admin@390.png project/screenshots/admin.webp');
t('AC1 save: nothing dropped is on disk or in source.json', kept.dropped.some((f) => existsSync(join(dKeep, f)) || kept.files.includes(f)), false);
{
  put(join(T, 'keep-config.md'), '## 2. Paths\n| Field | Value |\n|---|---|\n| Design canvases directory | `docs/design/` |\n');
  const env = { ...process.env, DESK_CONFIG: join(T, 'keep-config.md') };
  const r = repo('rKeepCli');
  const out = spawnSync('node', [BIN, 'save', sKeep, '--key', 'DS-90'], { cwd: r, env, encoding: 'utf8' });
  t('AC1 cli save: prints each dropped file', `${out.status} ${out.stdout.split('\n').filter((l) => l.startsWith('dropped: ')).length} ${out.stdout.includes('dropped: project/listed.png (a rendered screenshot')}`, '0 4 true');
}

// The README names the boards' folder, and what they load from the network.
const r658 = repo('r658');
const s658 = snapshot(join(T, 's658'));
put(join(s658, 'project/support.js'), [
  'var NS="http://www.w3.org/2000/svg",E="https://reactjs.org/docs/error-decoder.html?invariant=";',
  'load("https://cdn.jsdelivr.net/npm/react@18.3.1/umd/react.production.min.js");',
  "load('https://cdn.jsdelivr.net/npm/@babel/standalone@7.29.0/babel.min.js');",
].join('\n'));
save(s658, { root: r658, dir: DIR, tickets: [{ key: 'DS-658', boards: [] }], url: URL1, version: '1' });
const rm658 = read(join(r658, DIR, 'DS-658/README.md'));
const src658 = json(join(r658, DIR, 'DS-658/source.json'));
t('DS-658 AC1 save: README sends the reader to project/', rm658.includes('Open any board\'s HTML from `project/`'), true);
t('DS-658 AC1 save: each board\'s path is relative to the README', rm658.includes('| Admin 390 | 390px | project/admin-390.dc.html |') && rm658.includes('| Admin 1280 | 1280px | project/admin-1280.dc.html |'), true);
t('DS-658 AC1 save: and the path is there', existsSync(join(r658, DIR, 'DS-658/project/admin-390.dc.html')), true);
t('DS-658 AC2 save: README says the boards need the network, naming each host', rm658.includes('The boards need the network: they load files from `fonts.googleapis.com`, `cdn.jsdelivr.net`.'), true);
t('DS-658 AC2 save: and not that they render offline', rm658.includes('offline'), false);
t('DS-658 AC2 save: source.json records the boards\' folder and the remote loads', `${src658.home} ${src658.remote.join(' ')}`,
  'project https://fonts.googleapis.com/css2?family=Inter https://cdn.jsdelivr.net/npm/react@18.3.1/umd/react.production.min.js https://cdn.jsdelivr.net/npm/@babel/standalone@7.29.0/babel.min.js');
snapshotV3(join(T, 'v3-cdn'));
put(join(T, 'v3-cdn/artifact-type/dc-runtime.js'), 'x("https://cdn.jsdelivr.net/npm/react-dom@18.3.1/umd/react-dom.production.min.js")');
t('DS-658 AC2 collect: a CDN load in dc-runtime.js is remote', collect(join(T, 'v3-cdn')).remote.join(' '), 'https://cdn.jsdelivr.net/npm/react-dom@18.3.1/umd/react-dom.production.min.js');
t('DS-658 readme: a record with no remote list makes no offline claim', readme({ url: URL1, version: '1', fetched_at: 'x', tickets: [], boards: [] }).includes('Open any board\'s HTML from this folder.\n'), true);

// One canvas, several tickets: the second is added to the folder that already holds the artifact.
const b = save(s1, { root: r1, dir: DIR, tickets: [{ key: 'DS-53', boards: ['Admin 390'] }], url: `${URL1}/`, version: '7' });
t('save: a second ticket reuses the folder', `${b.path} ${b.reused}`, 'docs/design/DS-50/ true');
t('save: both tickets recorded', json(join(r1, DIR, 'DS-50/source.json')).tickets.map((x) => x.key).join(' '), 'DS-51 DS-53');
t('save: no second folder', existsSync(join(r1, DIR, 'DS-53')), false);

// Without an epic, the first ticket's key names the folder.
const r2 = repo('r2');
t('save: without an epic, under the ticket', save(s1, { root: r2, dir: DIR, tickets: [{ key: 'DS-60', boards: [] }], url: URL1, version: '7' }).path, 'docs/design/DS-60/');

// A snapshot missing a referenced font is refused whole.
const r3 = repo('r3');
const s3 = snapshot(join(T, 's3'), { font: false });
t('save: a missing referenced font refuses the save', throws(() => save(s3, { root: r3, dir: DIR, tickets: [{ key: 'DS-61', boards: [] }], url: URL1, version: '7' })).startsWith('4:not saved'), true);
t('save: nothing written when refused', existsSync(join(r3, DIR)), false);

// A batch snapshot carries every key sharing the canvas, so two workers write identical files.
const sb = snapshot(join(T, 'sb'));
writeRecord(sb, { url: URL1, version: '7', fetched_at: '2026-10-17T09:00:00Z', dir: 'DS-50', tickets: [{ key: 'DS-51', boards: [] }, { key: 'DS-52', boards: [] }], boards: [] });
const rA = repo('rA'); const rB = repo('rB');
save(sb, { root: rA, dir: DIR, tickets: [{ key: 'DS-51', boards: [] }] });
save(sb, { root: rB, dir: DIR, tickets: [{ key: 'DS-52', boards: [] }] });
t('save: parallel workers write the same source.json', read(join(rA, DIR, 'DS-50/source.json')) === read(join(rB, DIR, 'DS-50/source.json')), true);
t('save: and the same README', read(join(rA, DIR, 'DS-50/README.md')) === read(join(rB, DIR, 'DS-50/README.md')), true);
t('save: url and version come from the snapshot', json(join(rA, DIR, 'DS-50/source.json')).version, '7');

// ---- status and a re-save ----
t('status: same version is current', status(join(r1, DIR, 'DS-50'), '7').state, 'current');
t('status: another version is newer', status(join(r1, DIR, 'DS-50'), '8').state, 'newer');
t('status: by URL', status(URL1, '8', { root: r1, dir: DIR }).state, 'newer');
const s4 = snapshot(join(T, 's4'), { version: '8' });
rmSync(join(s4, 'project/styles'), { recursive: true });
put(join(s4, 'project/admin-390.dc.html'), '<script src="support.js"></script>');
const c = save(s4, { root: r1, dir: DIR, tickets: [{ key: 'DS-51', boards: [] }], url: URL1, version: '8' });
t('re-save: reports the version it replaced', `${c.previous}->${c.source.version}`, '7->8');
t('re-save: a file the new version dropped is removed', existsSync(join(r1, DIR, 'DS-50/project/styles/fonts.css')), false);
t('re-save: other tickets kept', c.source.tickets.map((x) => x.key).join(' '), 'DS-51 DS-53');

// DS-1547: no commit carries the fonts and images save copied. A save goes on a design ref, never a
// branch (DS-1287), so the whole folder stays out of git and save writes no .gitignore of its own.
const r1547 = repo('r1547');
const s1547 = snapshot(join(T, 's1547'));
put(join(s1547, 'project/admin-1280.dc.html'), '<script src="support.js"></script><img src="img/logo.png"><dc-import src="admin-390.dc.html"></dc-import>');
mkdirSync(join(s1547, 'project/img'), { recursive: true });
writeFileSync(join(s1547, 'project/img/logo.png'), Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
const sv1547 = save(s1547, { root: r1547, dir: DIR, tickets: [{ key: 'DS-1547', boards: [] }], url: URL1, version: '1' });
const git1547 = (...a) => execFileSync('git', ['-C', r1547, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' });
t('DS-1547 AC1 save: nothing saved, the font and the PNG included, is left for a commit to pick up', `${git1547('status', '--porcelain', '--untracked-files=all').trim() || 'clean'} ${existsSync(join(r1547, sv1547.path, '.gitignore'))}`, 'clean false');
// A folder committed before designs moved to design refs carries the .gitignore an earlier save wrote,
// listing its binaries, and the commit left those out.
put(join(r1547, '.git/info/exclude'), '');
put(join(r1547, sv1547.path, '.gitignore'), '# Written by desk-design save, which rewrites it on every save.\n/project/fonts/Inter.woff2\n/project/img/logo.png\n');
git1547('add', '--', sv1547.path); git1547('commit', '-q', '-m', 'canvas');
const committed1547 = git1547('ls-tree', '-r', '--name-only', 'HEAD').trim().split('\n').map((f) => f.slice(sv1547.path.length));
t('DS-1547 AC4 commit: no binary file is in the commit', committed1547.filter((f) => /\.(?:woff2|png)$/.test(f)).join(' '), '');
t('DS-1547 AC2 commit: the text files are', committed1547.join(' '),
  '.gitignore README.md project/admin-1280.dc.html project/admin-390.dc.html project/canvas.json project/styles/fonts.css project/support.js project/unrelated.txt source.json');
t('DS-1547 AC4 status: the binaries are ignored, nothing else is left over', git1547('status', '--porcelain', '--ignored').trim(),
  `!! ${sv1547.path}project/fonts/\n!! ${sv1547.path}project/img/`);
// Another checkout of the commit lacks the binaries: render and compare copy them back from the snapshot.
const clone1547 = join(T, 'r1547-clone');
execFileSync('git', ['clone', '-q', r1547, clone1547]);
const cloned1547 = join(clone1547, sv1547.path);
t('DS-1547 clone: the binaries are not in another checkout', ['project/fonts/Inter.woff2', 'project/img/logo.png'].map((f) => existsSync(join(cloned1547, f))).join(' '), 'false false');
const st1547 = join(T, 'st1547');
const lacks1547 = (e) => `${e.code}:${e.message.includes('which save keeps out of the commit')}`;
t('DS-1547 render: restores before it launches a browser', await render(cloned1547, { chromium: null, state: st1547, bps: [] }).then(() => 'no error', lacks1547), '4:true');
t('DS-1547 compare: restores before it reads the build', await compare(cloned1547, { chromium: null, state: st1547, storybook: join(T, 'nothing'), out: join(T, 'shots-1547') }).then(() => 'no error', lacks1547), '4:true');
t('DS-1547 restore: no snapshot of the saved version exits 4 naming the files', throws(() => restoreBinaries(cloned1547, { state: st1547 })).startsWith(`4:${cloned1547} lacks project/fonts/Inter.woff2, project/img/logo.png, which save keeps out of the commit`), true);
cpSync(s1547, join(st1547, 'designs/DS-1547'), { recursive: true });
put(join(st1547, 'designs/DS-1547/source.json'), JSON.stringify({ url: URL1, version: '1' }));
t('DS-1547 restore: copied back from the snapshot of that version', restoreBinaries(cloned1547, { state: st1547 }).join(' '), 'project/fonts/Inter.woff2 project/img/logo.png');
t('DS-1547 restore: the bytes are the snapshot\'s, and git still leaves them out', `${read(join(cloned1547, 'project/fonts/Inter.woff2'))} ${execFileSync('git', ['-C', clone1547, 'status', '--porcelain'], { encoding: 'utf8' }).trim() || 'clean'}`, 'FONT clean');
t('DS-1547 restore: nothing to do once they are there', restoreBinaries(cloned1547, { state: st1547 }).length, 0);
// Published from another checkout, such a folder carries its binaries onto its design ref.
// publish commits with git's own identity, which a CI runner lacks: give every publish below one.
for (const [k, v] of Object.entries({ GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' })) process.env[k] = v;
const clone1547b = join(T, 'r1547-clone-b');
execFileSync('git', ['clone', '-q', r1547, clone1547b]);
const pub1547 = publish(join(clone1547b, sv1547.path), { root: clone1547b, dir: DIR, ref: 'origin/main', visibility: 'private', state: st1547, now: '2026-12-02T00:00:00.000Z' });
t('DS-1547 publish: the ref holds the fonts and images the commit left out', `${pub1547.state} ${git1547('show', `${pub1547.ref}:project/fonts/Inter.woff2`)}`, 'published FONT');

// ---- check (the lint finding) ----
// checkTicket reads the base from the environment, so pin it: a runner inside a feature batch
// exports another default branch and batch, which these fixture repos do not have.
process.env.DESK_DEFAULT_BRANCH = 'main';
process.env.DESK_QUEUE = join(T, 'no-queue.json');
delete process.env.DESK_BATCH;
const issue = (desc, parent = { key: 'DS-50', fields: { issuetype: { name: 'Epic', hierarchyLevel: 1 } } }) => ({ key: 'DS-70', fields: { description: desc, parent } });
const r5 = repo('r5');
const git = (r, ...a) => execFileSync('git', ['-C', r, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
git(r1, 'add', '-f', '-A', '--', DIR); git(r1, 'commit', '-q', '-m', 'canvas');
const unsaved = checkTicket(issue(`h2. Outcome\nx\nh2. Design\n* [Admin|${URL1}]\nh2. Out of scope\n* https://claude.ai/design/p/later`), { root: r5, dir: DIR });
t('check: an unsaved link is one blocking finding', unsaved.map((f) => f.severity).join(' '), 'blocking');
t('check: it names the URL and the epic path', unsaved[0].message.includes(URL1) && unsaved[0].message.includes('docs/design/DS-50/'), true);
t('check: only the Design section is read', unsaved.some((f) => f.message.includes('later')), false);
t('check: no parent epic, the ticket path', checkTicket(issue(`h2. Design\n${URL1}`, null), { root: r5, dir: DIR })[0].message.includes('docs/design/DS-70/'), true);
t('check: saved and named is clean', checkTicket(issue(`h2. Design\n${URL1} · docs/design/DS-50/`), { root: r1, dir: DIR }).length, 0);
t('check: saved but the path not named is advisory', checkTicket(issue(`h2. Design\n${URL1}`), { root: r1, dir: DIR }).map((f) => f.severity).join(' '), 'advisory');
t('check: No UI is clean', checkTicket(issue('h2. Design\nNo UI.'), { root: r5, dir: DIR }).length, 0);
t('check: a markdown ticket file', checkTicket({ key: 'fix-x', text: `## Design\n${URL1}\n## Out of scope` }, { root: r5, dir: DIR })[0].severity, 'blocking');
// desk-jira's .md conversion escapes - and _ inside a code span, so Jira holds {{docs/design/DS\-50/}}.
t('check: wiki-escaped code spans read as written', checkTicket(issue(`h2. Design\n{{${URL1}}} · {{docs/design/DS\\-50/}}`), { root: r1, dir: DIR }).length, 0);
// In wiki markup `# item` is a numbered item (desk-jira writes markdown's `1. item` so), not a heading.
t('check: a wiki numbered item stays in the Design section', checkTicket(issue(`h2. Design\n# Canvas: ${URL1}\nh2. Out of scope`), { root: r5, dir: DIR }).map((f) => f.severity).join(' '), 'blocking');
const esc = checkTicket(issue('h2. Design\n{{https://claude.ai/design/p/ab\\-c\\_d}}'), { root: r5, dir: DIR });
t('check: an escaped link names the unescaped URL', esc.length === 1 && esc[0].message.includes('https://claude.ai/design/p/ab-c_d,'), true);
// A snapshot under the state directory (/desk-admit's, or autopilot's) is what a worker saves from.
const st = join(T, 'state');
put(join(st, 'designs/DS-70/source.json'), JSON.stringify({ url: `${URL1}#board`, version: '7' }));
const snapped = checkTicket(issue(`h2. Design\n${URL1}`), { root: r5, dir: DIR, state: st });
t('check: a snapshotted link is advisory, naming the snapshot', `${snapped.map((f) => f.severity).join(' ')} ${snapped[0]?.message.includes(`snapshotted at ${join(st, 'designs/DS-70')}`)}`, 'advisory true');
t('check: a feature batch reads the repo state\'s snapshot', checkTicket(issue(`h2. Design\n${URL1}`), { root: r5, dir: DIR, state: join(st, 'batches/DS-50') })[0].severity, 'advisory');
t('check: another artifact is still blocking', checkTicket(issue('h2. Design\nhttps://claude.ai/design/p/other'), { root: r5, dir: DIR, state: st })[0].severity, 'blocking');
const sev = (design) => checkTicket(issue(`h2. Design\n${design}\nh2. Out of scope`), { root: r5, dir: DIR, state: st + '-none' }).map((f) => f.severity).join(' ');
const noBoard = checkTicket(issue(`h2. Design\nThe epic's canvas: ${URL1}. No board for this ticket exists yet.\nh2. Out of scope`), { root: r5, dir: DIR, state: st + '-none' });
t('DS-860 AC1: a link the ticket uses no board from is advisory, saving nothing', `${noBoard.map((f) => f.severity).join(' ')} ${noBoard[0]?.message.includes('uses no board from it, so nothing needs saving')}`, 'advisory true');
t('DS-860 AC1: "this ticket uses no board" is advisory', sev(`${URL1}\nThis ticket uses no board from it.`), 'advisory');
t('DS-860 AC1: the ticket key in place of "this ticket" is advisory', sev(`${URL1}\nThere is no board specific to DS-70.`), 'advisory');
t('DS-860 AC1: another ticket\'s key is not this one', sev(`${URL1}\nThere is no board specific to DS-701.`), 'blocking');
t('DS-860 AC2: a link naming a board for the ticket still blocks', sev(`Board "Order summary" on ${URL1}. No board for the empty state.`), 'blocking');
t('DS-860 AC2: "no board for the empty state yet" beside a named board blocks', sev(`Board "Order summary" on ${URL1}. No board for the empty state yet.`), 'blocking');
t('DS-860 AC2: "the empty state has no board" beside a named board blocks', sev(`Board "Order summary" on ${URL1}. The empty state has no board.`), 'blocking');
t('DS-860 AC2: "no board for the error state in this ticket" blocks', sev(`Board "Order summary" on ${URL1}. No board for the error state in this ticket.`), 'blocking');
t('DS-860 AC2: a no-board note on one link leaves another blocking', sev(`* Epic canvas: ${URL1}. No board for this ticket.\n* Board "Order summary": https://claude.ai/design/p/other`), 'advisory blocking');
t('DS-860 AC2: a note beside a longer URL does not clear its prefix', sev(`No board for DS-70: https://claude.ai/design/p/other-v2\nBuild the Order summary board: https://claude.ai/design/p/other`), 'advisory blocking');
t('DS-860 AC2: "no board for DS-70\'s empty state" blocks', sev(`Build the Order summary board on ${URL1}. No board for DS-70’s empty state.`), 'blocking');
t('DS-860 AC1: "no board on this canvas for this ticket" is advisory', sev(`Epic canvas: ${URL1}. There is no board on this canvas for this ticket.`), 'advisory');
// A note on a line linking two artifacts could be about either, wherever it sits, so it clears neither.
for (const [where, line] of [
  ['beside the first link', `[A](${URL1}): no board on this canvas for this ticket; implement the Order Summary board on [B](https://claude.ai/design/p/other)`],
  ['between the links, about the second', `Build the Order summary board on [A](${URL1}); no board for this ticket on [B](https://claude.ai/design/p/other)`],
  ['in the second link\'s Jira label', `[A|${URL1}]: implement the Order Summary board; [No board for this ticket|https://claude.ai/design/p/other]`],
  ['in a label holding a semicolon', `[Build Order Summary|${URL1}] and [No board for this ticket; epic reference only|https://claude.ai/design/p/other]`],
  ['in a label holding brackets', `Build Order Summary on [A](${URL1}) and see [Epic canvas [reference], no board for this ticket; background only](https://claude.ai/design/p/other)`],
]) t(`DS-860 AC2: a note ${where} on a line linking two artifacts clears neither`, sev(line), 'blocking blocking');
t('DS-860 AC2: a phrase never runs across a two-link line left out between two lines', sev(`See [canvas](${URL1}). No board for\n[the empty state](${URL1}) (see [reference](https://claude.ai/design/p/other)).\nThis ticket implements [Order Summary](${URL1}).`), 'blocking blocking');
const fact2 = designFact(`h2. Design\n[A](${URL1}): no board on this canvas for this ticket; implement the Order Summary board on [B](https://claude.ai/design/p/other)\nh2. Out of scope`, { state: st + '-none', key: 'DS-70' });
t('DS-860: triage\'s design fact keeps both canvases a line links beside a no-board note', fact2.canvases.length, 2);
const fact = designFact(`h2. Design\nThe epic's canvas: ${URL1}. No board for this ticket exists yet.\nh2. Out of scope`, { state: st + '-none', key: 'DS-70' });
t('DS-860: triage\'s design fact leaves out a canvas the ticket uses no board from', fact.canvases.length, 0);

// ---- a claude.ai artifact the ticket links outside its Design section (a spec, notes) ----
const SPEC = 'https://claude.ai/public/artifacts/spec-1';
const specTicket = () => issue(`h2. Outcome\nThe spec: ${SPEC}. Chat: https://claude.ai/chat/xyz\nh2. Design\nNo UI.\nh2. Out of scope\n* https://claude.ai/artifact/later`);
t('issue-1381 AC1 linkedArtifacts: an artifact anywhere but Design and Out of scope, never a chat link',
  linkedArtifacts(`## Goal\n${SPEC}\nhttps://claude.ai/chat/xyz\n## Design\n${URL1}\n## Comments\n${URL1} and https://claude.ai/artifact/n2\n## Out of scope\nhttps://claude.ai/artifact/later`).join(' '), `${SPEC} https://claude.ai/artifact/n2`);
const specUnsaved = checkTicket(specTicket(), { root: r5, dir: DIR, state: `${st}-none` });
t('issue-1381 AC1 check: an unsaved artifact outside the Design section blocks, naming it and the interactive read',
  `${specUnsaved.map((f) => f.severity).join(' ')} ${specUnsaved[0]?.message.includes(SPEC)} ${specUnsaved[0]?.message.includes('read it once in an interactive session')}`, 'blocking true true');
t('issue-1381 AC1 triage\'s design fact carries it as an artifact a worker cannot read yet', JSON.stringify(designFact(specTicket().fields.description, { state: `${st}-none`, key: 'DS-70' }).artifacts), JSON.stringify([{ url: SPEC, saved: null, snapshot: null }]));
put(join(st, 'designs/DS-70-spec/source.json'), JSON.stringify({ url: SPEC, version: '1', kind: 'page' }));
t('issue-1381 AC1 check: once snapshotted it is advisory, the worker saving it from there', checkTicket(specTicket(), { root: r5, dir: DIR, state: st }).map((f) => f.severity).join(' '), 'advisory');
const rS = repo('rS');
put(join(rS, DIR, 'DS-70/source.json'), JSON.stringify({ url: SPEC, version: '1', kind: 'page' }));
git(rS, 'add', '-A'); git(rS, 'commit', '-q', '-m', 'spec');
t('issue-1381 AC1 check: once saved in the repo it is clean', checkTicket(specTicket(), { root: rS, dir: DIR }).length, 0);
// The link-to-copy mapping a worker reads in place of the link: the repo copy, else the snapshot, else none.
const copies = (root, state) => copiesOf(specTicket().fields.description, { root, dir: DIR, ref: 'main', state }).map((c) => `${c.url}=${c.copy}`).join(' ');
t('issue-1381 AC2 copies: the saved folder in the repo', copies(rS, `${st}-none`), `${SPEC}=docs/design/DS-70/`);
t('issue-1381 AC2 copies: the snapshot where nothing is saved', copies(r5, st), `${SPEC}=${join(st, 'designs/DS-70-spec')}`);
t('issue-1381 AC2 copies: none where neither is', copies(r5, `${st}-none`), `${SPEC}=null`);

// ---- check reads the base on origin, not a checkout's working tree ----
// A main checkout behind origin/main: the canvas is merged on origin only, and another sits in the
// checkout's working tree only.
const origin = join(T, 'origin.git');
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
const ahead = join(T, 'ahead');
execFileSync('git', ['clone', '-q', origin, ahead], { stdio: 'ignore' });
put(join(ahead, 'README.md'), 'x'); git(ahead, 'add', '-A'); git(ahead, 'commit', '-q', '-m', 'init'); git(ahead, 'push', '-q', 'origin', 'main');
const behind = join(T, 'behind');
execFileSync('git', ['clone', '-q', origin, behind], { stdio: 'ignore' });
put(join(ahead, DIR, 'DS-90/source.json'), JSON.stringify({ url: URL1, version: '1' }));
git(ahead, 'add', '-A'); git(ahead, 'commit', '-q', '-m', 'canvas'); git(ahead, 'push', '-q', 'origin', 'main');
git(behind, 'fetch', '-q', 'origin');
const LOCAL = 'https://claude.ai/design/p/local-only';
put(join(behind, DIR, 'DS-91/source.json'), JSON.stringify({ url: LOCAL, version: '1' }));
t('base: the behind checkout\'s working tree lacks the merged canvas', existsSync(join(behind, DIR, 'DS-90')), false);
const onOrigin = checkTicket(issue(`h2. Design\n${URL1} · docs/design/DS-90/`), { root: behind, dir: DIR, ref: 'origin/main' });
t('AC1: a canvas saved on origin/<base> is found, though the working tree lacks it', onOrigin.length, 0);
const localOnly = checkTicket(issue(`h2. Design\n${LOCAL} · docs/design/DS-91/`), { root: behind, dir: DIR, ref: 'origin/main' });
t('AC2: a canvas only in the working tree is blocking', localOnly.map((f) => f.severity).join(' '), 'blocking');
t('AC2: the finding names the ref it read', localOnly[0]?.message.includes(`no copy is saved under ${DIR}/ on origin/main`), true);
t('check: a ref that does not resolve is blocking, not a crash', checkTicket(issue(`h2. Design\n${URL1}`), { root: behind, dir: DIR, ref: 'origin/nope' })[0]?.severity, 'blocking');
// The command line reads origin/<default branch> from whichever directory it runs in.
put(join(T, 'base.md'), '## 0. Repo\n| Field | Value |\n|---|---|\n| Default branch | `main` |\n\n## 2. Paths\n| Field | Value |\n|---|---|\n| Design canvases directory | `docs/design/` |\n');
const baseEnv = { ...process.env, DESK_CONFIG: join(T, 'base.md'), DESK_QUEUE: join(T, 'no-queue.json'), DESK_AUTOPILOT_STATE: join(T, 'base-state') };
for (const k of ['DESK_DESIGN_DIR', 'DESK_DEFAULT_BRANCH', 'DESK_BATCH']) delete baseEnv[k];
put(join(T, 'DS-92.md'), `# DS-92\n\n## Design\n${URL1} · docs/design/DS-90/\n`);
put(join(T, 'DS-93.md'), `# DS-93\n\n## Design\n${LOCAL} · docs/design/DS-91/\n`);
for (const [cwd, where] of [[behind, 'the behind checkout'], [join(behind, DIR), 'a subdirectory of it']]) {
  const found = spawnSync('node', [BIN, 'check', join(T, 'DS-92.md')], { cwd, env: baseEnv, encoding: 'utf8' });
  t(`AC3: check run in ${where} finds the canvas on origin/main`, `${found.status} ${found.stdout.trim()}`, '0 ok: no unsaved Claude Design canvas');
  const missing = spawnSync('node', [BIN, 'check', join(T, 'DS-93.md')], { cwd, env: baseEnv, encoding: 'utf8' });
  t(`AC3: check run in ${where} refuses the working-tree-only canvas`, missing.status === 1 && missing.stdout.includes('on origin/main'), true);
}

// ---- a single-page artifact: no canvas.json, one page and the files it loads ----
const page = join(T, 'page');
put(join(page, 'source.json'), JSON.stringify({ url: 'https://claude.ai/artifact/PAGE1', version: '3', dir: 'DS-90', tickets: [{ key: 'DS-91', boards: [] }] }));
put(join(page, 'project/index.html'), '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter"><link rel="stylesheet" href="page.css"><h1>after</h1>');
put(join(page, 'project/page.css'), 'h1 { color: red }');
t('collect: a page with no canvas.json is the page and what it loads', `${collect(page).canvas} ${collect(page).files.join(' ')}`, 'null project/index.html project/page.css');
const rP = repo('rP');
const sp = save(page, { root: rP, dir: DIR, tickets: [{ key: 'DS-91', boards: [] }] });
t('save: a single page is saved with no canvas.json asked for', `${sp.path} ${existsSync(join(rP, DIR, 'DS-90/project/index.html'))} ${existsSync(join(rP, DIR, 'DS-90/project/page.css'))}`, 'docs/design/DS-90/ true true');
t('save: a single page has no boards', sp.source.boards.length, 0);
t('render plan: a page with no width renders at the widths asked for only', renderPlan([{ name: 'index', width: null }], [390, 1280]).shots.map((s) => s.width).join(' '), '390 1280');
t('render plan: a page with no width and none asked for renders once, not drawn', renderPlan([{ name: 'index', width: null }]).shots.map((s) => `${s.width}:${s.drawn}`).join(' '), '1280:false');
const nested = join(T, 'nested');
put(join(nested, 'source.json'), JSON.stringify({ url: 'https://claude.ai/artifact/PAGE2', version: '1' }));
put(join(nested, 'project/index.html'), '<h1>home</h1>');
put(join(nested, 'project/about/team.html'), '<h1>team</h1>');
t('collect: a page\'s home is its shallowest HTML, not the first alphabetically', collect(nested).home, 'project');
t('collect: neither a canvas, a deck nor a page is refused', throws(() => collect(join(T, 'state/designs'))).startsWith('2:no canvas.json, deck.json or page'), true);

// ---- import: a design's self-contained HTML export ----
const IST = join(T, 'import-state');
const XURL = 'https://claude.ai/artifact/EXPORT1';
const exportFile = join(T, 'downloads', 'Billing go-live — Design.html');
const exportPage = (h) => `<html><head><style>@font-face { font-family: Brand; src: url("data:font/woff2;base64,AA") }</style>
<link rel="canonical" href="https://example.com/billing"></head><body><img src="data:image/png;base64,AA"><a href="https://example.com/">site</a><h1>${h}</h1></body></html>`;
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const at = (p, iso) => utimesSync(p, new Date(iso), new Date(iso));
const keys = (...k) => k.map((key) => ({ key, boards: [] }));
put(exportFile, exportPage('v1'));
at(exportFile, '2026-11-01T08:59:00.000Z');
t('loads: a page\'s srcs, stylesheets and CSS urls in page order, not its links',loads('<a href="https://x/">x</a><link rel="canonical" href="https://x/c"><link rel="stylesheet" href="s.css"><img src="i.png"><style>@import "f.css"; b { background: url(b.png) }</style>').join(' '), 's.css i.png f.css b.png');
t('loads: every srcset candidate, a data: URL\'s comma kept in it', loads('<img srcset="data:image/png;base64,AA 1x, https://cdn.example.com/a.png 2x"><source srcset=b.webp>').join(' '), 'data:image/png;base64,AA https://cdn.example.com/a.png b.webp');
t('loads: a poster, and a binding in a URL to another host', loads('<video poster="p.jpg"></video><img src="https://cdn.example.com/{{id}}.png"><img src="{{local}}">').join(' '), 'p.jpg https://cdn.example.com/{{id}}.png');
t('loads: an inline script\'s code and a comment are not loads', loads('<!-- <img src="https://x/c.png"> --><script>c.src=k.src;new URL(e);m.src = "https://x/y.js"</script><script src="data:text/javascript,1"></script>').join(' '), 'data:text/javascript,1');
t('loads: a <!-- in a script or a stylesheet hides nothing after it', loads('<script>var s="<!--"</script><img src="https://x/a.png"><style><!-- b { background: url(https://x/b.png) } --></style><p title="<!--">t</p><img src="c.png">').join(' '), 'https://x/a.png https://x/b.png c.png');
t('loads: an attribute named inside another\'s value is not read', loads('<div title="see src=x.png">t</div>').length, 0);
t('loads: an SVG image or use, an object, and a module\'s imports', loads('<svg><image href="https://x/i.png"/><use xlink:href="u.svg#a"/></svg><object data="o.pdf"></object><script type="module">import { a } from "https://x/m.js"; import("./d.js"); x.import("no"); e==="import"; f("x-import")</script><script type="application/json">{"import": "no"}</script>').join(' '), 'https://x/i.png u.svg#a o.pdf https://x/m.js ./d.js');
t('loads: a minified import, and every re-export', loads('<script type="module">import{a}from"https://x/m.js";import*as b from\'https://x/n.js\';import c,{d}from"./c.js";import"./s.js";export*from"https://x/o.js";export { a } from "https://x/p.js";export{e as f}from"./q.js";export const g="from";var h={from:"no"}</script>').join(' '), 'https://x/m.js https://x/n.js ./c.js ./s.js https://x/o.js https://x/p.js ./q.js');
t('loads: the design runtime inlined as a script is no load', loads(`<script>${read(join(dirname(BIN), '..', '..', 'docs/design/DS-215/support.js'))}</script>`).join(' '), '');
const imp = importExport(exportFile, { state: IST, url: XURL, epic: 'KAN-727', tickets: keys('KAN-746', 'KAN-747', 'KAN-749'), now: '2026-11-01T09:00:00.000Z' });
const impSrc = json(join(IST, 'designs/KAN-727/source.json'));
t('AC1 import: the page lands under <state>/designs/<E>/project/', `${imp.path === join(IST, 'designs/KAN-727')} ${read(join(IST, 'designs/KAN-727/project/index.html')) === exportPage('v1')}`, 'true true');
t('AC1 import: source.json records the export, its hash and its modified time', `${impSrc.from} | ${impSrc.file} | ${impSrc.sha256 === sha(exportFile)} | ${impSrc.version}`, 'export | Billing go-live — Design.html | true | 2026-11-01T08:59:00.000Z');
t('AC1 import: every key is recorded', impSrc.tickets.map((x) => x.key).join(' '), 'KAN-746 KAN-747 KAN-749');
t('AC1 import: it is a single-page snapshot', `${collect(imp.path).canvas} ${collect(imp.path).files.join(' ')}`, 'null project/index.html');
t('AC1 import: check is advisory for every key given', ['KAN-746', 'KAN-747', 'KAN-749'].map((key) => checkTicket({ key, text: `## Design\n${XURL}\n` }, { root: r5, dir: DIR, state: IST }).map((f) => f.severity).join(',')).join(' '), 'advisory advisory advisory');
const rX = repo('rX');
const savedX = save(imp.path, { root: rX, dir: DIR, tickets: [] });
t('import then save: the repo copy keeps the export\'s record', `${savedX.path} ${savedX.source.from} ${savedX.source.sha256 === impSrc.sha256} ${savedX.source.version}`, 'docs/design/KAN-727/ export true 2026-11-01T08:59:00.000Z');
t('import then save: the README names the export', read(join(rX, DIR, 'KAN-727/README.md')).includes('from Billing go-live — Design.html, an HTML export of <https://claude.ai/artifact/EXPORT1>'), true);
t('status: the saved export is current at its version', status(join(rX, DIR, 'KAN-727'), impSrc.version).state, 'current');
t('AC5: the same export again keeps its version', importExport(exportFile, { state: IST, url: XURL, tickets: keys('KAN-746') }).source.version, '2026-11-01T08:59:00.000Z');
put(exportFile, exportPage('v2'));
at(exportFile, '2026-11-02T10:00:00.000Z');
const imp2 = importExport(exportFile, { state: IST, url: XURL, tickets: keys('KAN-746') });
t('AC5: a later export replaces the snapshot, in the folder holding the artifact', `${imp2.path === imp.path} ${imp2.previous}->${imp2.source.version} ${read(join(imp.path, 'project/index.html')).includes('v2')}`, 'true 2026-11-01T08:59:00.000Z->2026-11-02T10:00:00.000Z true');
t('AC5: status reports the saved copy as moved on', status(join(rX, DIR, 'KAN-727'), imp2.source.version).state, 'newer');
put(exportFile, exportPage('v3'));
at(exportFile, '2026-11-02T10:00:00.000Z');
const imp3 = importExport(exportFile, { state: IST, url: XURL, tickets: keys('KAN-746') });
t('AC5: a different export with the same modified time is still a new version', imp3.source.version, `2026-11-02T10:00:00.000Z+${sha(exportFile).slice(0, 12)}`);
put(exportFile, exportPage('v4'));
at(exportFile, '2026-11-02T10:00:00.000Z');
t('AC5: a third export with that time never takes the first one\'s version', importExport(exportFile, { state: IST, url: XURL, tickets: keys('KAN-746') }).source.version, `2026-11-02T10:00:00.000Z+${sha(exportFile).slice(0, 12)}`);
put(exportFile, exportPage('v3'));
at(exportFile, '2026-11-02T10:00:00.000Z');
importExport(exportFile, { state: IST, url: XURL, tickets: keys('KAN-746') });
const linked = join(T, 'downloads', 'linked.html');
put(linked, '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Brand"><script src="app.js"></script><h1>x</h1>');
const IST4 = join(T, 'import-state-4');
t('AC4: an export that loads a URL is refused, naming the first one', throws(() => importExport(linked, { state: IST4, url: 'https://claude.ai/artifact/X4', tickets: keys('KAN-9') })), '4:not imported: linked.html is not a self-contained page: it loads https://fonts.googleapis.com/css2?family=Brand. Export the design again as one HTML file, or snapshot the artifact');
put(linked, '<script src="app.js"></script>');
t('AC4: a relative file is a load too', throws(() => importExport(linked, { state: IST4, url: 'https://claude.ai/artifact/X4', tickets: keys('KAN-9') })).includes('it loads app.js.'), true);
t('AC4: nothing is recorded', existsSync(join(IST4, 'designs')), false);
t('import: another artifact in the folder is refused', throws(() => importExport(exportFile, { state: IST, url: 'https://claude.ai/artifact/OTHER', epic: 'KAN-727', tickets: keys('KAN-1') })).startsWith('2:'), true);

// ---- a design the base tracks (a legacy folder), and the retired propose ----
const pOrigin = join(T, 'propose-origin.git');
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', pOrigin]);
const pRoot = join(T, 'propose-root');
execFileSync('git', ['clone', '-q', pOrigin, pRoot], { stdio: 'ignore' });
put(join(pRoot, 'README.md'), 'x'); git(pRoot, 'add', '-A'); git(pRoot, 'commit', '-q', '-m', 'init'); git(pRoot, 'push', '-q', 'origin', 'main');
// A folder committed before design refs: the legacy copy a base still tracks.
save(imp.path, { root: pRoot, dir: DIR, tickets: [], epic: 'KAN-727' });
git(pRoot, 'add', '-f', '-A', '--', `${DIR}/KAN-727`); git(pRoot, 'commit', '-q', '-m', 'legacy design'); git(pRoot, 'push', '-q', 'origin', 'main');
git(pRoot, 'fetch', '-q', 'origin');
{
  const pCli = spawnSync('node', [BIN, 'propose', imp.path], { cwd: pRoot, env: baseEnv, encoding: 'utf8' });
  t('DS-1287 propose is retired: exit 2, pointing at save then publish, and nothing committed', `${pCli.status} ${pCli.stderr.includes('desk-design save')} ${pCli.stderr.includes('desk-design publish')} ${git(pRoot, 'status', '--porcelain').trim()}`, '2 true true ');
}
t('AC3: a later ticket on the canvas reads the committed copy', checkTicket({ key: 'KAN-750', text: `## Design\n${XURL} · docs/design/KAN-727/\n` }, { root: pRoot, dir: DIR, ref: 'origin/main', state: IST }).length, 0);

// ---- DS-1290 publish and fetch: designs on refs/desk/designs/<FOLDER>, against a local bare remote ----
// Each clone has a .gitattributes that would rewrite line endings. The stylesheet is text with CR LF
// endings, which that filter would change, so a byte-identical copy proves no filter touched it; the
// font has a CR LF and a NUL in it, so binary bytes survive too.
const files = (d) => readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(d.length + 1)).sort();
const sameBytes = (a, b) => { const fa = files(a); const fb = files(b); return fa.join() === fb.join() && fa.every((f) => readFileSync(join(a, f)).equals(readFileSync(join(b, f)))); };
const dOrigin = join(T, 'design-refs.git');
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', dOrigin]);
const clone = (name) => { const d = join(T, name); execFileSync('git', ['clone', '-q', dOrigin, d], { stdio: 'ignore' }); return d; };
const dA = clone('design-a');
put(join(dA, '.gitattributes'), '* text=auto eol=crlf\n'); put(join(dA, 'README.md'), 'x\n');
git(dA, 'add', '-A'); git(dA, 'commit', '-q', '-m', 'init'); git(dA, 'push', '-q', 'origin', 'main');
const dSnap = snapshot(join(T, 'design-snap'));
writeFileSync(join(dSnap, 'project/fonts/Inter.woff2'), Buffer.from([0x46, 0x0d, 0x0a, 0x00, 0xff, 0x0a]));
put(join(dSnap, 'project/styles/fonts.css'), "@font-face {\r\n  src: url('../fonts/Inter.woff2?v=1') format('woff2');\r\n}\r\n");
put(join(dSnap, 'source.json'), JSON.stringify({ url: 'https://claude.ai/design/p/refs1', version: '1', dir: 'DS-1300', tickets: [{ key: 'DS-1300', boards: [] }] }));
const built = (snap, name) => { const r = repo(`built-${name}`); save(snap, { root: r, dir: DIR, tickets: [], epic: 'DS-1300', now: '2026-12-02T00:00:00.000Z' }); return join(r, DIR, 'DS-1300'); };
const NOW = '2026-12-02T00:00:00.000Z';
const DSTATE = join(T, 'design-state');
const P = { root: dA, dir: DIR, ref: 'origin/main', visibility: 'private', state: DSTATE, now: NOW };
const sourceOf = (r, ref) => JSON.parse(git(r, 'show', `${ref}:source.json`));
const lsRemote = (pat) => git(dA, 'ls-remote', 'origin', pat).trim().split('\n').filter(Boolean).map((l) => l.split('\t')[1]);
const p1 = publish(dSnap, P);
t('DS-1290 AC1 publish: pushes refs/desk/designs/<FOLDER>', `${p1.state} ${p1.ref} ${lsRemote('refs/desk/designs/*').join(' ')}`, 'published refs/desk/designs/DS-1300 refs/desk/designs/DS-1300');
t('DS-1290 AC1 publish: no branch is created', lsRemote('refs/heads/*').join(' '), 'refs/heads/main');
const unpackedA = join(T, 'design-a-tree');
unpackTree(dA, p1.ref, unpackedA);
t('DS-1290 AC1 publish: the ref\'s tree is the folder exactly as save built it', sameBytes(unpackedA, built(dSnap, 'v1')), true);
t('DS-1290 AC1 publish: a CR LF text file keeps its CR LF on the ref', git(dA, 'show', `${p1.ref}:project/styles/fonts.css`).includes('{\r\n'), true);
t('DS-1290 AC1 publish: the checkout is untouched', `${git(dA, 'status', '--porcelain').trim()}|${existsSync(join(dA, DIR))}`, '|false');
t('DS-1290 publish: the same design again pushes nothing', publish(dSnap, P).state, 'unchanged');
put(join(dSnap, 'source.json'), JSON.stringify({ ...json(join(dSnap, 'source.json')), version: '2' }));
put(join(dSnap, 'project/admin-390.dc.html'), read(join(dSnap, 'project/admin-390.dc.html')).replace('v7', 'v8'));
const p2 = publish(dSnap, P);
t('DS-1290 AC2 re-save: the new commit\'s parent is the version before', `${p2.state} ${p2.parent === p1.sha} ${git(dA, 'rev-parse', `${p2.sha}^`).trim() === p1.sha}`, 'published true true');
t('DS-1290 AC2 re-save: origin\'s ref is the new commit', git(dA, 'ls-remote', 'origin', p1.ref).split('\t')[0] === p2.sha, true);
t('DS-1290 AC2 re-save: the record carries on from the version before', `${sourceOf(dA, p2.ref).version} ${sourceOf(dA, p2.ref).tickets.map((x) => x.key).join(' ')}`, '2 DS-1300');
// AC3: a fresh clone downloads no design ref until asked, then unpacks a byte-identical folder.
const dB = clone('design-b');
t('DS-1290 a fresh clone fetches no design refs', git(dB, 'for-each-ref', 'refs/desk/').trim(), '');
t('DS-1290 AC5 fetch: the refs come down from origin', fetchDesignRefs(dB).ok, true);
const u = unpackDesign(dB, DIR, 'DS-1300');
t('DS-1290 AC5 fetch: unpacked into the design directory', `${u.state} ${u.path} ${u.version}`, 'fetched docs/design/DS-1300/ 2');
t('DS-1290 AC5 fetch: byte-identical to the folder save built', sameBytes(join(dB, DIR, 'DS-1300'), built(dSnap, 'v2')), true);
// AC6: the clone's .gitignore does not list the design directory, and git status still shows nothing.
t('DS-1290 AC6 fetch: no .gitignore lists the design directory', existsSync(join(dB, '.gitignore')), false);
t('DS-1290 AC6 fetch: git status shows nothing under the design directory', git(dB, 'status', '--porcelain', '--untracked-files=all').trim(), '');
t('DS-1290 AC6 fetch: through the clone\'s shared info/exclude', read(join(dB, '.git/info/exclude')).split('\n').includes(`/${DIR}/`), true);
t('DS-1291 fetch: a copy already at the newest version is left as it is', `${unpackDesign(dB, DIR, 'DS-1300').state} ${sameBytes(join(dB, DIR, 'DS-1300'), built(dSnap, 'v2'))}`, 'current true');
t('DS-1290 AC6 fetch: the exclude line is written once', read(join(dB, '.git/info/exclude')).split('\n').filter((l) => l === `/${DIR}/`).length, 1);
t('DS-1290 fetch: a design never published is refused', throws(() => unpackDesign(dB, DIR, 'DS-9999')).startsWith('4:no design DS-9999'), true);
// A saved folder in the checkout publishes as it is.
const dSaved = save(dSnap, { root: dB, dir: DIR, tickets: [], epic: 'DS-1300', now: NOW });
t('DS-1290 publish: a saved folder unchanged since the ref pushes nothing', publish(join(dB, dSaved.path), { ...P, root: dB }).state, 'unchanged');
put(join(dB, DIR, 'DS-1300/notes.txt'), 'added by hand\n');
const p3 = publish(join(dB, DIR, 'DS-1300'), { ...P, root: dB });
t('DS-1290 publish: a saved folder is pushed as it is', `${p3.state} ${p3.parent === p2.sha} ${git(dB, 'show', `${p3.ref}:notes.txt`)}`, 'published true added by hand\n');
t('DS-1290 publish: a path deeper in the design directory is refused', throws(() => publish(join(dB, DIR, 'DS-1300/project'), { ...P, root: dB })).startsWith('2:'), true);
// fetch replaces a copy of an earlier version, and keeps a save not yet published.
put(join(dB, DIR, 'DS-1300/draft.txt'), 'not published\n');
t('DS-1290 fetch: a save not yet published is kept', `${unpackDesign(dB, DIR, 'DS-1300').state} ${existsSync(join(dB, DIR, 'DS-1300/draft.txt'))}`, 'local true');
unpackTree(dB, p2.sha, join(dB, DIR, 'DS-1300'));
t('DS-1290 fetch: a copy of an earlier version is brought up to date', `${unpackDesign(dB, DIR, 'DS-1300').state} ${existsSync(join(dB, DIR, 'DS-1300/notes.txt'))}`, 'fetched true');
const clashDir = join(T, 'design-clash');
put(join(clashDir, 'source.json'), JSON.stringify({ url: 'https://claude.ai/design/p/clash', version: '1', dir: 'KAN-727' }));
put(join(clashDir, 'project/index.html'), '<h1>clash</h1>');
t('DS-1290 publish: a folder the base tracks for another artifact is refused', throws(() => publish(clashDir,{ ...P, root: pRoot })).includes('docs/design/KAN-727/ on origin/main holds'), true);
const other = join(T, 'design-other');
put(join(other, 'source.json'), JSON.stringify({ url: 'https://claude.ai/design/p/other', version: '1', dir: 'DS-1300' }));
put(join(other, 'project/index.html'), '<h1>other</h1>');
t('DS-1290 publish: a folder whose ref holds another artifact is refused', throws(() => publish(other, P)).includes('already holds https://claude.ai/design/p/refs1'), true);
// AC1 the keep rule: the renders are left off the ref and returned to print, everything else is pushed.
const kSnap = snapshot(join(T, 'design-keep-snap'));
put(join(kSnap, 'source.json'), JSON.stringify({ url: 'https://claude.ai/design/p/keep1', version: '1', dir: 'DS-1310', tickets: [{ key: 'DS-1310', boards: [] }] }));
mkdirSync(join(kSnap, 'project/screens'), { recursive: true });
writeFileSync(join(kSnap, 'project/screens/old@390.png'), PNG);
const k1 = publish(kSnap, P);
const treeFiles = (r, ref) => git(r, 'ls-tree', '-r', '--name-only', ref).trim().split('\n');
t('DS-1290 AC1 keep rule, snapshot: a render under screens/ is dropped and returned to print', `${k1.state} ${k1.dropped.join()} ${treeFiles(dA, k1.ref).includes('project/screens/old@390.png')}`, 'published project/screens/old@390.png false');
const kSaved = join(dB, save(kSnap, { root: dB, dir: DIR, tickets: [], epic: 'DS-1310', now: NOW }).path);
put(join(kSaved, 'source.json'), JSON.stringify({ ...json(join(kSaved, 'source.json')), screens: { images: [{ file: 'board@1280.jpg' }] } }));
writeFileSync(join(kSaved, 'board@1280.jpg'), PNG);
put(join(kSaved, 'screens/screens.json'), JSON.stringify({ images: [{ file: 'screens/a@390.png' }] }));
put(join(kSaved, 'screens/.gitignore'), '/a@390.png\n'); writeFileSync(join(kSaved, 'screens/a@390.png'), PNG);
put(join(kSaved, 'png/old.png'), PNG); put(join(kSaved, 'screenshots/x.webp'), PNG);
put(join(kSaved, 'png/hero.png'), PNG); put(join(kSaved, 'notes.md'), 'The hero is ![hero](png/hero.png).\n');
put(join(kSaved, '.DS_Store'), 'finder\n');
const k2 = publish(kSaved, { ...P, root: dB });
t('DS-1290 AC1 keep rule, saved folder: every render, its render records and .DS_Store are dropped and returned to print', `${k2.state} ${k2.dropped.join()}`, 'published .DS_Store,board@1280.jpg,png/old.png,screens/.gitignore,screens/a@390.png,screens/screens.json,screenshots/x.webp');
t('DS-1290 AC1 keep rule, saved folder: nothing dropped is on the ref', k2.dropped.filter((f) => treeFiles(dB, k2.ref).includes(f)).join(), '');
t('DS-1290 AC1 keep rule, saved folder: the image a text file names and the other files are kept', `${treeFiles(dB, k2.ref).includes('png/hero.png')} ${treeFiles(dB, k2.ref).includes('notes.md')} ${treeFiles(dB, k2.ref).includes('source.json')} ${treeFiles(dB, k2.ref).some((f) => /\.(png|jpg|webp)$/.test(f) && f !== 'png/hero.png')}`, 'true true true false');
// AC3, AC4: a second clone publishing an older version is refused, naming both, unless --force.
put(join(kSnap, 'source.json'), JSON.stringify({ ...json(join(kSnap, 'source.json')), version: '2' }));
put(join(kSnap, 'project/admin-390.dc.html'), read(join(kSnap, 'project/admin-390.dc.html')).replace('v7', 'v8'));
const k3 = publish(kSnap, P);
const dE = clone('design-e');
const kOld = join(T, 'design-keep-old');
cpSync(kSnap, kOld, { recursive: true });
put(join(kOld, 'source.json'), JSON.stringify({ ...json(join(kOld, 'source.json')), version: '1' }));
const remoteSha = (ref) => git(dA, 'ls-remote', 'origin', ref).split('\t')[0];
const older = publish(kOld, { ...P, root: dE });
t('DS-1290 AC3 publish: an older version than origin\'s is refused, naming both', `${older.state} ${older.version} ${older.newer} ${remoteSha(k3.ref) === k3.sha}`, 'older 1 2 true');
const forced = publish(kOld, { ...P, root: dE, force: true });
t('DS-1290 AC4 publish --force: the older version becomes the ref\'s newest commit', `${forced.state} ${forced.parent === k3.sha} ${remoteSha(k3.ref) === forced.sha} ${sourceOf(dE, forced.ref).version}`, 'published true true 1');
// AC7: a folder matching an older version apart from its rendered screens/ is brought up to date.
const dF = clone('design-f');
fetchDesignRefs(dF); unpackDesign(dF, DIR, 'DS-1310');
const fSaved = join(dF, DIR, 'DS-1310');
put(join(fSaved, 'screens/screens.json'), JSON.stringify({ images: [{ file: 'screens/admin@390.png' }] }));
writeFileSync(join(fSaved, 'screens/admin@390.png'), PNG);
put(join(kSnap, 'source.json'), JSON.stringify({ ...json(join(kSnap, 'source.json')), version: '3' }));
const k4 = publish(kSnap, P);
fetchDesignRefs(dF);
const f7 = unpackDesign(dF, DIR, 'DS-1310');
t('DS-1290 AC7 fetch: a rendered copy of an older version takes the newer one', `${k4.state} ${f7.state} ${f7.version} ${existsSync(join(fSaved, 'screens'))}`, 'published fetched 3 false');
// AC11: no publish pushes a branch.
t('DS-1290 AC11 publish: origin gains no desk-designs/* branch', lsRemote('refs/heads/*').join(' '), 'refs/heads/main');
// AC4: a base that still tracks the folder and has no ref for it is read as before.
const tracked = { key: 'KAN-751', text: `## Design\n${XURL} · docs/design/KAN-727/\n` };
const pRefs = publishedDesigns(pRoot, DIR);
t('DS-1290 AC4 readers: no ref, so the tracked copy is found as before', `${pRefs.offline} ${checkTicket(tracked, { root: pRoot, dir: DIR, ref: 'origin/main', refs: pRefs }).length}`, 'false 0');
t('DS-1290 AC4 copies: the tracked copy', copiesOf(tracked.text, { root: pRoot, dir: DIR, ref: 'origin/main', refs: pRefs }).map((c) => c.copy).join(), 'docs/design/KAN-727/');
// The readers count a published design as saved, and copies reads the folder it unpacks to.
const onRefs = { key: 'DS-1301', text: '## Design\nhttps://claude.ai/design/p/refs1 · docs/design/DS-1300/\n' };
const cRefs = publishedDesigns(clone('design-c'), DIR);
t('DS-1290 readers: a published design is saved', checkTicket(onRefs, { root: join(T, 'design-c'), dir: DIR, ref: 'origin/main', refs: cRefs }).length, 0);
t('DS-1290 readers: without the refs it is not', checkTicket(onRefs, { root: join(T, 'design-c'), dir: DIR, ref: 'origin/main' }).map((f) => f.severity).join(), 'blocking');
t('DS-1290 copies: a published design is read from its folder, naming the ref', copiesOf(onRefs.text, { root: join(T, 'design-c'), dir: DIR, ref: 'origin/main', refs: cRefs }).map((c) => `${c.copy} ${c.ref}`).join(), 'docs/design/DS-1300/ refs/desk/designs/DS-1300');
put(join(T, 'design-c', DIR, 'DS-1300/source.json'), JSON.stringify({ url: 'https://claude.ai/design/p/clash' }));
// A --filter=blob:none clone fetches the refs without their blobs: the readers still read each
// source.json, fetching it on demand from origin, and count the published design as saved.
git(dOrigin, 'config', 'uploadpack.allowFilter', 'true');
const dLazy = join(T, 'design-lazy');
execFileSync('git', ['clone', '-q', '--filter=blob:none', `file://${dOrigin}`, dLazy], { stdio: 'ignore' });
fetchDesignRefs(dLazy);
t('DS-1290 blob:none: the fetched design refs arrive without their blobs', git(dLazy, 'rev-list', '--objects', '--missing=print', 'refs/desk/designs/DS-1300').split('\n').some((l) => l.startsWith('?')), true);
const lazyRefs = publishedDesigns(dLazy, DIR);
t('DS-1290 blob:none: publishedDesigns reads the published design', `${lazyRefs.offline} ${lazyRefs.designs.map((d) => `${d.name} ${d.url}`).includes('DS-1300 https://claude.ai/design/p/refs1')}`, 'false true');
t('DS-1290 blob:none: checkTicket counts the published design as saved', checkTicket(onRefs, { root: dLazy, dir: DIR, ref: 'origin/main', refs: lazyRefs }).length, 0);
// Offline, the same clone cannot fetch the design's other blobs: copies reads the local snapshot,
// saying so, and the folder it would unpack to is left as it was.
const lazyState = join(T, 'design-lazy-state');
put(join(lazyState, 'designs/DS-1300/source.json'), JSON.stringify({ url: 'https://claude.ai/design/p/refs1', version: '1' }));
git(dLazy, 'remote', 'set-url', 'origin', join(T, 'no-such-origin.git'));
const lazyOff = publishedDesigns(dLazy, DIR);
const lazyWarn = [];
const lazyCopies = readCopies(onRefs.text, { root: dLazy, dir: DIR, ref: 'origin/main', state: lazyState, refs: lazyOff, warn: (m) => lazyWarn.push(m) });
t('DS-1290 blob:none offline: copies reads the local snapshot', `${lazyOff.offline} ${lazyCopies.map((c) => `${c.copy} ${c.ref}`).join()}`, `true ${join(lazyState, 'designs/DS-1300')} null`);
t('DS-1290 blob:none offline: copies says it could not unpack the ref', lazyWarn.some((m) => m.startsWith('design: could not unpack refs/desk/designs/DS-1300') && m.includes(join(lazyState, 'designs/DS-1300'))), true);
t('DS-1290 blob:none offline: no folder is made for the ref it could not unpack', existsSync(join(dLazy, DIR, 'DS-1300')), false);
put(join(dLazy, DIR, 'DS-1300/keep.txt'), 'untouched\n');
t('DS-1290 blob:none offline: unpackTree refuses a missing blob and writes nothing', `${throws(() => unpackTree(dLazy, 'refs/desk/designs/DS-1300', join(dLazy, DIR, 'DS-1300'))).startsWith('3:could not read')} ${readdirSync(join(dLazy, DIR, 'DS-1300')).join()}`, 'true keep.txt');
t('DS-1290 copies: a folder holding another artifact is not read as the published design',copiesOf(onRefs.text, { root: join(T, 'design-c'), dir: DIR, ref: 'origin/main', refs: cRefs }).map((c) => `${c.copy} ${c.ref}`).join(), 'null null');
// AC5: with origin unreachable, the readers fall back on this machine's copies and say so.
git(dB, 'remote', 'set-url', 'origin', join(T, 'no-such-origin.git'));
const offline = publishedDesigns(dB, DIR);
t('DS-1290 AC5 offline: the fetch fails and says so', `${offline.offline} ${!!offline.error}`, 'true true');
const offFound = checkTicket(onRefs, { root: dB, dir: DIR, ref: 'origin/main', refs: offline });
t('DS-1290 AC5 offline: the design ref as last fetched still counts', offFound.map((f) => f.severity).join(), 'advisory');
t('DS-1290 AC5 offline: the reader says it fell back', offFound[0]?.message.startsWith('design: could not fetch the design refs from origin') && offFound[0]?.message.includes('the local snapshot'), true);
const offSnap = checkTicket({ key: 'KAN-752', text: `## Design\n${XURL}\n` }, { root: dB, dir: DIR, ref: 'origin/main', state: IST, refs: offline });
t('DS-1290 AC5 offline: a snapshot-only design is read from the local snapshot, saying so', `${offSnap.map((f) => f.severity).join()} ${offSnap.some((f) => f.message.includes(`snapshotted at ${join(IST, 'designs/KAN-727')}`))}`, 'advisory,advisory true');
const keptIn = (name) => json(join(DSTATE, 'designs', name, 'source.json'));
const offPub = throws(() => publish(dSnap, { ...P, root: dB }));
t('DS-1290 AC14 unreachable: publish fails with exit 3, naming the reason', `${offPub.startsWith('3:could not reach origin')} ${offPub.includes(`the design is kept in ${join(DSTATE, 'designs', 'DS-1300')}`)}`, 'true true');
t('DS-1290 AC14 unreachable: the design is copied into the state\'s designs', `${keptIn('DS-1300').url} ${keptIn('DS-1300').version}`, 'https://claude.ai/design/p/refs1 2');
t('DS-1290 no origin at all is not offline', publishedDesigns(repo('design-no-origin'), DIR).offline, false);
// A pre-push hook that refuses every push: a design push does not run it.
put(join(dA, '.git/hooks/pre-push'), '#!/bin/sh\nexit 1\n'); chmodSync(join(dA, '.git/hooks/pre-push'), 0o755);
put(join(dSnap, 'source.json'), JSON.stringify({ ...json(join(dSnap, 'source.json')), version: '3' }));
const p4 = publish(dSnap, P);
t('DS-1290 publish: a refusing pre-push hook does not stop a design push', `${p4.state} ${remoteSha(p4.ref) === p4.sha}`, 'published true');
t('DS-1290 AC11 publish: still no desk-designs/* branch on origin', lsRemote('refs/heads/*').join(' '), 'refs/heads/main');
const dD = clone('design-d');
t('DS-1290 fetch: a clone reads the design refs alone', `${fetchDesignRefs(dD).ok} ${designsOnRefs(dD, DIR).map((d) => `${d.name}@${d.version}`).join()} ${git(dD, 'for-each-ref', '--format=%(refname)', 'refs/remotes/').includes('desk-designs')}`, 'true DS-1300@3,DS-1310@3 false');
// AC14: a push origin refuses keeps the design on this machine and fails, naming the reason.
put(join(dOrigin, 'hooks/pre-receive'), '#!/bin/sh\necho no design refs here >&2\nexit 1\n'); chmodSync(join(dOrigin, 'hooks/pre-receive'), 0o755);
put(join(dSnap, 'source.json'), JSON.stringify({ ...json(join(dSnap, 'source.json')), version: '4' }));
const refused = throws(() => publish(dSnap, P));
t('DS-1290 AC14 refused: publish fails with exit 3, naming the reason', `${refused.startsWith('3:could not push refs/desk/designs/DS-1300 to origin')} ${refused.includes('kept in')} ${remoteSha(p4.ref) === p4.sha}`, 'true true true');
t('DS-1290 AC14 refused: the newer version replaces the older copy in the state\'s designs', keptIn('DS-1300').version, '4');
rmSync(join(dOrigin, 'hooks/pre-receive'));
const unread = throws(() => publish(dSnap, { ...P, visibility: null }));
t('DS-1290 AC14 visibility unread: exit 3, naming the reason, nothing pushed', `${unread.startsWith('3:could not read whether the repo is private')} ${remoteSha(p4.ref) === p4.sha}`, 'true true');
// AC12: in a public repo a new save is pushed nowhere and stays on this machine.
const before = lsRemote('refs/*').join(' ');
const pub = publish(dSnap, { ...P, visibility: 'public' });
t('DS-1290 AC12 public: nothing is pushed, the design is in the state\'s designs', `${pub.state} ${pub.path} ${lsRemote('refs/*').join(' ') === before}`, `public ${join(DSTATE, 'designs', 'DS-1300')} true`);
const pubSaved = publish(kSaved, { ...P, root: dB, visibility: 'public' });
t('DS-1290 AC12 public: a saved worktree folder is copied into the state\'s designs', `${pubSaved.state} ${pubSaved.path} ${keptIn('DS-1310').url} ${existsSync(join(DSTATE, 'designs', 'DS-1310', 'notes.md'))}`, `public ${join(DSTATE, 'designs', 'DS-1310')} https://claude.ai/design/p/keep1 true`);
// AC13: publish keeps a folder a public repo's base tracks local; migrate pushes such folders itself.
const pOriginRefs = () => git(pRoot, 'ls-remote', 'origin', 'refs/desk/*').trim();
t('DS-1290 AC13 public: plain publish keeps a tracked folder local', `${publish(imp.path, { ...P, root: pRoot, visibility: 'public' }).state} ${pOriginRefs()}`, 'public ');
// A folder the branch still tracks is not unpacked over.
put(join(dD, DIR, 'DS-1300/source.json'), '{}'); git(dD, 'add', '-A'); git(dD, 'commit', '-q', '-m', 'tracked');
git(dD, 'update-ref', 'refs/desk/designs/DS-1300', p4.sha);
t('DS-1290 fetch: a folder this branch tracks is left alone', `${unpackDesign(dD, DIR, 'DS-1300').state} ${read(join(dD, DIR, 'DS-1300/source.json'))}`, 'tracked {}');

// ---- DS-1291: triage, lint and a worker's worktree read a design published only on a ref ----
const gRoot = clone('design-g');
const gRefs = refsFor(onRefs.text, gRoot, DIR);
t('DS-1291 refsFor: a ticket linking a design reads origin\'s design refs', `${gRefs.offline} ${gRefs.designs.some((d) => d.name === 'DS-1300')}`, 'false true');
t('DS-1291 refsFor: a ticket linking none never reaches origin', refsFor('## Design\nNo UI.\n', gRoot, DIR), null);
// A state holding no snapshot, so `saved` alone says whether the design is readable.
const gState = join(gRoot, '.no-snapshots');
const gFact = designFact(onRefs.text, { root: gRoot, dir: DIR, ref: 'origin/main', state: gState, key: 'DS-1301', refs: gRefs });
t('DS-1291 AC2 designFact: a ref-only design is saved, in the folder a worktree holds it in', gFact.canvases.map((c) => c.saved).join(), 'docs/design/DS-1300/');
t('DS-1291 AC2 designFact: so the plan finds no design gap and no unread canvas', `${designGap({ design: gFact })} ${designPark({ design: gFact })}`, 'null null');
t('DS-1291 AC2 designFact: without the refs it is not saved', designFact(onRefs.text, { root: gRoot, dir: DIR, ref: 'origin/main', state: gState, key: 'DS-1301' }).canvases.map((c) => c.saved).join(), '');
// Not DSTATE: the AC12 publish above snapshotted refs1 there, which lint would read as a copy.
process.env.DESK_AUTOPILOT_STATE = gState;
const lintDesign = (root) => lintTicket({ key: 'DS-1301', text: onRefs.text }, { root, dir: DIR, ref: 'origin/main' }).filter((f) => f.rule === 'design' && f.message.includes('refs1')).map((f) => f.severity).join();
t('DS-1291 AC3 lint: a ref-only design is not reported missing', lintDesign(gRoot), '');
t('DS-1291 AC3 lint: in a clone with no such ref it is', lintDesign(repo('design-lint-none')), 'blocking');
// AC6: a local worker's worktree holds the published design, and each copy is rendered once, before it starts.
const hRoot = clone('design-h');
const renders = [];
const okRender = (abs) => { renders.push(abs); put(join(abs, 'screens/screens.json'), JSON.stringify({ version: json(join(abs, 'source.json')).version })); return { code: 0, out: '' }; };
const hIssue = { key: 'DS-1301', text: onRefs.text };
const h1 = prepare(hIssue, { root: hRoot, dir: DIR, ref: 'origin/main', state: DSTATE, refs: refsFor(onRefs.text, hRoot, DIR), renderDir: okRender });
t('DS-1291 AC6 prepare: the published design is unpacked into the worktree\'s design directory', `${h1.fetched.join()} ${json(join(hRoot, DIR, 'DS-1300/source.json')).url} ${h1.park}`, 'docs/design/DS-1300/ from refs/desk/designs/DS-1300 https://claude.ai/design/p/refs1 null');
t('DS-1291 AC6 prepare: and rendered once', `${h1.rendered.join()} ${renders.join()}`, `docs/design/DS-1300/ ${join(hRoot, DIR, 'DS-1300/')}`);
t('DS-1291 AC6 prepare: its copy stays out of git status', git(hRoot, 'status', '--porcelain').trim(), '');
prepare(hIssue, { root: hRoot, dir: DIR, ref: 'origin/main', state: DSTATE, refs: refsFor(onRefs.text, hRoot, DIR), renderDir: okRender });
t('DS-1291 AC6 prepare: screens already of its version are not rendered again', renders.length, 1);
// C13: a design folder the branch tracks only unrelated files in is unpacked around them, and rendered.
{
  const kRoot = clone('design-h-tracked');
  put(join(kRoot, DIR, 'DS-1300/README.md'), 'hand-written\n'); git(kRoot, 'add', '-A'); git(kRoot, 'commit', '-q', '-m', 'track a readme');
  const kRenders = [];
  const k1 = prepare(hIssue, { root: kRoot, dir: DIR, ref: 'origin/main', state: DSTATE, refs: refsFor(onRefs.text, kRoot, DIR), renderDir: (abs) => { kRenders.push(abs); return okRender(abs); } });
  t('DS-1291 C13 prepare: a folder tracking only a README.md gets the design unpacked around it, and rendered',
    `${k1.fetched.join()} ${k1.park} ${json(join(kRoot, DIR, 'DS-1300/source.json')).url} ${kRenders.length}`, 'docs/design/DS-1300/ from refs/desk/designs/DS-1300 null https://claude.ai/design/p/refs1 1');
  t('DS-1291 C13 prepare: the tracked README.md is left as the branch has it, and says so',
    `${read(join(kRoot, DIR, 'DS-1300/README.md'))}${git(kRoot, 'status', '--porcelain').trim()} ${k1.warnings.some((w) => w.includes('tracks README.md'))}`, 'hand-written\n true');
  const k2 = unpackDesign(kRoot, DIR, 'DS-1300');
  t('DS-1291 C13 unpack again: the copy is already the ref\'s version, the tracked file kept', `${k2.state} ${k2.kept.join()}`, 'current README.md');
  put(join(kRoot, DIR, 'DS-1300/extra.html'), '<p>not published</p>');
  t('DS-1291 C13 unpack: a save beside the tracked file that no version has is left alone', unpackDesign(kRoot, DIR, 'DS-1300').state, 'local');
}
// DS-1804: a copy the base tracks at the ref's folder, differing from the ref, no longer shadows it in a worker's worktree.
{
  const sRoot = clone('design-shadow');
  const sDir = join(sRoot, DIR, 'DS-1300');
  put(join(sDir, 'source.json'), JSON.stringify({ url: 'https://claude.ai/design/p/refs1', version: '1' }));
  put(join(sDir, 'project/index.html'), '<h1>stale copy</h1>');
  git(sRoot, 'add', '-A'); git(sRoot, 'commit', '-q', '-m', 'an old tracked copy');
  const headTree = git(sRoot, 'rev-parse', `HEAD:${DIR}/DS-1300`).trim();
  const sRenders = [];
  const s1 = prepare(hIssue, { root: sRoot, dir: DIR, ref: 'origin/main', state: DSTATE, refs: refsFor(onRefs.text, sRoot, DIR), renderDir: (abs) => { sRenders.push(abs); return okRender(abs); } });
  const refVersion = sourceOf(sRoot, 'refs/desk/designs/DS-1300').version;
  t('DS-1804 AC1 prepare: the worker renders the ref, not the tracked copy',
    `${s1.park} ${json(join(sDir, 'source.json')).version === refVersion} ${existsSync(join(sDir, 'project/index.html')) && read(join(sDir, 'project/index.html')).includes('stale copy')} ${sRenders.join()}`, `null true false ${join(sRoot, DIR, 'DS-1300/')}`);
  t('DS-1804 AC1 prepare: the folder is byte for byte the ref\'s', (() => { const ref = join(T, 'design-shadow-ref'); unpackTree(sRoot, 'refs/desk/designs/DS-1300', ref); return files(ref).every((f) => readFileSync(join(ref, f)).equals(readFileSync(join(sDir, f)))) && files(sDir).filter((f) => !f.startsWith('screens')).join() === files(ref).join(); })(), true);
  t('DS-1804 AC2 prepare: the mismatch is named, with the tracked copy\'s tree on HEAD',
    s1.shadowed.map((s) => `${s.path} ${s.ref} ${s.tree === headTree} ${s.sha === git(sRoot, 'rev-parse', 'refs/desk/designs/DS-1300').trim()}`).join(), 'docs/design/DS-1300/ refs/desk/designs/DS-1300 true true');
  t('DS-1804 prepare: the tracked files are skip-worktree in this worktree, so git status shows nothing',
    `${git(sRoot, 'ls-files', '-v', '--', `${DIR}/DS-1300/`).trim().split('\n').map((l) => l[0]).join('')} ${git(sRoot, 'status', '--porcelain', '--untracked-files=all').trim()}`, 'SS ');
  git(sRoot, 'add', '-A');
  t('DS-1804 prepare: and the worker\'s commit carries no design file', git(sRoot, 'diff', '--cached', '--name-only').trim(), '');
  const s2 = prepare(hIssue, { root: sRoot, dir: DIR, ref: 'origin/main', state: DSTATE, refs: refsFor(onRefs.text, sRoot, DIR), renderDir: (abs) => { sRenders.push(abs); return okRender(abs); } });
  t('DS-1804 prepare again: still named, and its render is not redone', `${s2.shadowed.map((s) => s.tree === headTree).join()} ${sRenders.length}`, 'true 1');
  t('DS-1804 fetch: an interactive checkout still reads the tracked copy', unpackDesign(sRoot, DIR, 'DS-1300').state, 'tracked');
  // The base then changes the tracked copy (its clean-up PR): git refuses to merge it over a shadowed file
  // until unshadowDesigns restores it.
  const upRoot = join(T, 'design-shadow-up');
  execFileSync('git', ['clone', '-q', sRoot, upRoot], { stdio: 'ignore' });
  git(upRoot, 'rm', '-q', '-r', `${DIR}/DS-1300`); git(upRoot, 'commit', '-q', '-m', 'the stale copy removed');
  git(sRoot, 'fetch', '-q', upRoot, 'HEAD');
  const upTip = git(sRoot, 'rev-parse', 'FETCH_HEAD').trim();
  const merge = () => { try { git(sRoot, 'merge', '-q', '--ff-only', upTip); return 'merged'; } catch (e) { return /overwritten/.test(String(e.stderr)) ? 'refused' : `failed: ${e.stderr}`; } };
  t('DS-1804 a shadowed copy: git refuses a merge that changes it', merge(), 'refused');
  const unshadowed = () => `${unshadowDesigns(sRoot, DIR).restored.length} ${read(join(sDir, 'project/index.html'))} ${git(sRoot, 'ls-files', '-v', '--', `${DIR}/DS-1300/`).trim().split('\n').map((l) => l[0]).join('')} ${files(sDir).filter((f) => !f.startsWith('screens')).join()} ${git(sRoot, 'status', '--porcelain').trim()}`;
  t('DS-1804 unshadow: restores the tracked files, unmarked, and takes the ref\'s own files away', unshadowed(), '2 <h1>stale copy</h1> HH project/index.html,source.json ');
  const again = unpackDesign(sRoot, DIR, 'DS-1300', { shadow: true });
  t('DS-1804 unshadow then prepare: the copy is shadowed afresh', `${again.state} ${again.shadowed === headTree} ${json(join(sDir, 'source.json')).version === refVersion}`, 'fetched true true');
  // The worker's own commands around a merge: unshadow before it, shadow after it, and the ref is read again.
  {
    const issueFile = join(T, 'DS-1301.md'); put(issueFile, onRefs.text);
    const cliS = (...a) => { const r = spawnSync('node', [BIN, ...a], { cwd: sRoot, env: baseEnv, encoding: 'utf8' }); return `${r.status} ${r.stdout.trim()}${r.stderr.trim()}`; };
    const refDir = join(T, 'design-shadow-ref');
    const isRef = () => files(sDir).filter((f) => !f.startsWith('screens')).join() === files(refDir).join() && files(refDir).every((f) => readFileSync(join(refDir, f)).equals(readFileSync(join(sDir, f))));
    const undone = cliS('unshadow');
    const stale = read(join(sDir, 'project/index.html'));
    const redone = cliS('shadow', issueFile);
    t('DS-1804 cli unshadow: the stale copy is back for the merge', `${undone} ${stale}`, '0 unshadowed: 2 tracked design file(s) restored as the branch has them <h1>stale copy</h1>');
    t('DS-1804 cli shadow after the merge: the worker reads the ref again, and git status is clean', `${redone.split(' ')[0]} ${isRef()} [${git(sRoot, 'status', '--porcelain').trim()}]`, '0 true []');
    t('DS-1804 cli shadow: names the mismatch and the copy left to render, rendering nothing', `${redone.includes('shadowed: docs/design/DS-1300/')} ${redone.includes('not rendered: docs/design/DS-1300/')} ${existsSync(join(sDir, 'screens'))}`, 'true true false');
    t('DS-1804 cli shadow again: already the ref\'s, so nothing changes', `${cliS('shadow', issueFile).split(' ')[0]} ${isRef()}`, '0 true');
    const logged = read(join(T, 'base-state/design-refs.jsonl')).trim().split('\n').map((l) => JSON.parse(l));
    t('DS-1804 AC2 cli: the mismatch met twice is one line in the log', logged.map((r) => `${r.kind} ${r.path} ${r.ref} ${r.tree === headTree}`).join('|'), 'shadow docs/design/DS-1300/ refs/desk/designs/DS-1300 true');
    // A save written over the shadowed files (still marked, so git status shows nothing) is never overwritten.
    put(join(sDir, 'source.json'), JSON.stringify({ url: 'https://claude.ai/design/p/refs1', version: '100' }));
    put(join(sDir, 'project/index.html'), '<h1>my save</h1>');
    const whole = files(sDir).join();
    const held = cliS('unshadow');
    t('DS-1804 cli unshadow: a save over the shadowed files is refused, naming each file', `${held.slice(0, 1)} ${held.includes('held: docs/design/DS-1300/')} ${held.includes('project/index.html, source.json')}`, '3 true true');
    t('DS-1804 cli unshadow: and the save is left whole, still marked', `${read(join(sDir, 'project/index.html'))} ${json(join(sDir, 'source.json')).version} ${files(sDir).join() === whole} ${git(sRoot, 'ls-files', '-v', '--', `${DIR}/DS-1300/`).trim().split('\n').map((l) => l[0]).join('')}`, '<h1>my save</h1> 100 true SS');
    const said = cliS('shadow', issueFile);
    t('DS-1804 cli shadow: nor does it overwrite the save, and it says so', `${said.includes('holds a save not on refs/desk/designs/DS-1300')} ${read(join(sDir, 'project/index.html'))}`, 'true <h1>my save</h1>');
    // An edit to a marked file alone, with no ref in this clone to compare it with, is held too.
    git(sRoot, 'update-ref', '-d', 'refs/desk/designs/DS-1300');
    t('DS-1804 unshadow with the ref gone: the save is still held', unshadowDesigns(sRoot, DIR).held.map((h) => h.path).join(), 'docs/design/DS-1300/');
    fetchDesignRefs(sRoot);
    unpackTree(sRoot, 'refs/desk/designs/DS-1300', sDir);
  }
  // The design is republished (the refs are shared by every worktree) between prepare and unshadow, to a
  // version holding none of the files on disk but source.json: the older version's files still go.
  {
    const refName = 'refs/desk/designs/DS-1300';
    const old = git(sRoot, 'rev-parse', refName).trim();
    const env = { ...process.env, GIT_INDEX_FILE: join(T, 'design-shadow-republish.index') };
    const g = (args, input) => execFileSync('git', ['-C', sRoot, ...args], { env, input, encoding: 'utf8' }).trim();
    g(['read-tree', '--empty']);
    const src = g(['hash-object', '-w', '--stdin'], JSON.stringify({ url: 'https://claude.ai/design/p/refs1', version: '99' }));
    const page = g(['hash-object', '-w', '--stdin'], '<h1>republished</h1>');
    g(['update-index', '--add', '--cacheinfo', `100644,${src},source.json`, '--cacheinfo', `100644,${page},project/new.html`]);
    const next = g(['commit-tree', g(['write-tree']), '-p', old, '-m', 'design: DS-1300, version 99']);
    git(sRoot, 'update-ref', refName, next);
    const before = files(sDir).filter((f) => !f.startsWith('screens') && f !== 'project/index.html' && f !== 'source.json').length > 0;
    t('DS-1804 unshadow after a republish: the older version\'s files go too', `${before} ${unshadowed()}`, 'true 2 <h1>stale copy</h1> HH project/index.html,source.json ');
    const re = unpackDesign(sRoot, DIR, 'DS-1300', { shadow: true });
    t('DS-1804 unshadow after a republish: so the next prepare shadows the copy with the new version', `${re.state} ${re.shadowed === headTree} ${json(join(sDir, 'source.json')).version}`, 'fetched true 99');
    unshadowDesigns(sRoot, DIR);
    git(sRoot, 'update-ref', refName, old);
    unpackDesign(sRoot, DIR, 'DS-1300', { shadow: true });
  }
  put(join(sDir, 'mine.md'), 'a note of mine\n');
  const noted = unshadowDesigns(sRoot, DIR);
  t('DS-1804 unshadow: a folder with a file that is not the ref\'s beside the marked ones is left whole', `${noted.restored.length} ${noted.held.map((h) => h.files.join()).join()} ${read(join(sDir, 'mine.md')).trim()} ${json(join(sDir, 'source.json')).version === refVersion}`, '0 mine.md a note of mine true');
  git(sRoot, 'clean', '-q', '-f', '-x', '--', `${DIR}/DS-1300/mine.md`);
  t('DS-1804 unshadow: with that file gone it is restored', unshadowed(), '2 <h1>stale copy</h1> HH project/index.html,source.json ');
  t('DS-1804 unshadow: and the merge goes ahead', merge(), 'merged');
  const after = unpackDesign(sRoot, DIR, 'DS-1300', { shadow: true });
  t('DS-1804 the base removed the copy: the ref is read as for any untracked copy', `${after.state} ${after.shadowed ?? 'none'} ${json(join(sDir, 'source.json')).version === refVersion}`, 'fetched none true');
  t('DS-1804 unshadow: nothing shadowed is a no-op', JSON.stringify(unshadowDesigns(sRoot, DIR)), '{"restored":[],"held":[]}');
  // AC3: a tracked copy that is the ref's newest version is read as before: nothing marked, nothing named.
  const eRoot = clone('design-shadow-equal');
  fetchDesignRefs(eRoot);
  unpackTree(eRoot, 'refs/desk/designs/DS-1300', join(eRoot, DIR, 'DS-1300'));
  git(eRoot, 'add', '-f', '-A'); git(eRoot, 'commit', '-q', '-m', 'the ref\'s copy, tracked');
  const e1 = prepare(hIssue, { root: eRoot, dir: DIR, ref: 'origin/main', state: DSTATE, refs: refsFor(onRefs.text, eRoot, DIR), renderDir: okRender });
  t('DS-1804 AC3 prepare: a tracked copy the same as the ref is read as before, nothing named',
    `${e1.park} ${e1.shadowed.length} ${git(eRoot, 'ls-files', '-v', '--', `${DIR}/DS-1300/`).trim().split('\n').every((l) => l[0] === 'H')}`, 'null 0 true');
  // A tracked copy changed in this worktree is never overwritten.
  const dRoot = clone('design-shadow-dirty');
  put(join(dRoot, DIR, 'DS-1300/source.json'), JSON.stringify({ url: 'https://claude.ai/design/p/refs1', version: '1' }));
  git(dRoot, 'add', '-A'); git(dRoot, 'commit', '-q', '-m', 'an old tracked copy');
  put(join(dRoot, DIR, 'DS-1300/source.json'), JSON.stringify({ url: 'https://claude.ai/design/p/refs1', version: '1', note: 'edited here' }));
  fetchDesignRefs(dRoot);
  t('DS-1804 unpack: a tracked copy with a change in this worktree is left as it is',
    `${unpackDesign(dRoot, DIR, 'DS-1300', { shadow: true }).state} ${json(join(dRoot, DIR, 'DS-1300/source.json')).note}`, 'tracked edited here');
  // Nor one beside a file the branch does not track: a save not yet published is never deleted.
  const uRoot = clone('design-shadow-untracked');
  put(join(uRoot, DIR, 'DS-1300/source.json'), JSON.stringify({ url: 'https://claude.ai/design/p/refs1', version: '1' }));
  git(uRoot, 'add', '-A'); git(uRoot, 'commit', '-q', '-m', 'an old tracked copy');
  put(join(uRoot, DIR, 'DS-1300/README.md'), 'not published yet\n');
  fetchDesignRefs(uRoot);
  t('DS-1804 unpack: a tracked copy beside an untracked save is left as it is, the save kept',
    `${unpackDesign(uRoot, DIR, 'DS-1300', { shadow: true }).state} ${read(join(uRoot, DIR, 'DS-1300/README.md')).trim()} ${git(uRoot, 'ls-files', '-v', '--', `${DIR}/DS-1300/`).trim()[0]}`, 'tracked not published yet H');
  const uSaid = [];
  readCopies(onRefs.text, { root: uRoot, dir: DIR, ref: 'origin/main', state: gState, refs: refsFor(onRefs.text, uRoot, DIR), shadow: true, warn: (m) => uSaid.push(m) });
  t('DS-1804 readCopies: a stale copy left in place is said to be read instead of the ref', uSaid.filter((m) => m.includes('files the branch does not track (README.md)') && m.includes('not the ref')).length, 1);
  // A tracked copy with no source.json (as an old hand-committed folder has) shadows the ref too: its own files
  // that differ are replaced by the ref's, and the files beside them that no render reads are kept.
  {
    const nRoot = clone('design-shadow-no-source');
    fetchDesignRefs(nRoot);
    const nDir = join(nRoot, DIR, 'DS-1300');
    const refDir = join(T, 'design-shadow-ref-n');
    unpackTree(nRoot, 'refs/desk/designs/DS-1300', refDir);
    // One of the ref's own files, tracked with stale content; one tracked just as the ref has it.
    const [staleFile, sameFile] = files(refDir).filter((f) => f.startsWith('project/')).sort((a, b) => /\.html$/.test(b) - /\.html$/.test(a));
    put(join(nDir, staleFile), '<h1>stale copy</h1>');
    mkdirSync(join(nDir, sameFile, '..'), { recursive: true }); writeFileSync(join(nDir, sameFile), readFileSync(join(refDir, sameFile)));
    put(join(nDir, 'canvas.json'), '{"boards":[]}');
    put(join(nDir, 'README.md'), 'hand-written\n'); put(join(nDir, 'notes.md'), 'our notes\n');
    git(nRoot, 'add', '-f', '-A'); git(nRoot, 'commit', '-q', '-m', 'an old tracked copy with no source.json');
    const nTree = git(nRoot, 'rev-parse', `HEAD:${DIR}/DS-1300`).trim();
    const flags = () => git(nRoot, 'ls-files', '-v', '--', `${DIR}/DS-1300/`).trim().split('\n').filter((l) => l[0] === 'S').map((l) => l.slice(2 + DIR.length + '/DS-1300/'.length)).sort().join();
    // A ref whose blob this clone cannot read leaves the copy as it was, unmarked, so a later setup shadows it.
    const blob = git(nRoot, 'rev-parse', `refs/desk/designs/DS-1300:${staleFile}`).trim();
    const goodRef = git(nRoot, 'rev-parse', 'refs/desk/designs/DS-1300').trim();
    const lost = blob.replace(/^./, (c) => (c === '0' ? '1' : '0'));
    const badTree = execFileSync('git', ['-C', nRoot, 'mktree', '--missing'], { input: `100644 blob ${lost}\tsource.json\n100644 blob ${lost}\tcanvas.json\n`, encoding: 'utf8' }).trim();
    git(nRoot, 'update-ref', 'refs/desk/designs/DS-1300', git(nRoot, 'commit-tree', badTree, '-p', goodRef, '-m', 'a version with a lost blob').trim());
    const lostSaid = throws(() => unpackDesign(nRoot, DIR, 'DS-1300', { shadow: true }));
    t('DS-1804 a ref that cannot be read: the tracked copy stays as it was, unmarked', `${/left as it was/.test(lostSaid)} [${flags()}] ${read(join(nDir, staleFile))}`, 'true [] <h1>stale copy</h1>');
    git(nRoot, 'update-ref', 'refs/desk/designs/DS-1300', goodRef);
    const nRenders = [];
    const go = () => prepare(hIssue, { root: nRoot, dir: DIR, ref: 'origin/main', state: DSTATE, refs: refsFor(onRefs.text, nRoot, DIR), renderDir: (abs) => { nRenders.push(abs); return okRender(abs); } });
    const isRef = () => files(refDir).filter((f) => f !== 'README.md').every((f) => existsSync(join(nDir, f)) && readFileSync(join(refDir, f)).equals(readFileSync(join(nDir, f))));
    const n1 = go();
    t('DS-1804 AC1 no source.json tracked: the worker renders the ref, with no stale file or board left beside it',
      `${n1.park} ${isRef()} ${existsSync(join(nDir, 'canvas.json'))} ${nRenders.length}`, 'null true false 1');
    t('DS-1804 AC2 no source.json tracked: the mismatch is named, with the tracked copy\'s tree',
      n1.shadowed.map((s) => `${s.path} ${s.ref} ${s.tree === nTree}`).join(), 'docs/design/DS-1300/ refs/desk/designs/DS-1300 true');
    t('DS-1804 no source.json tracked: only the differing files are marked, the others kept, and git status is clean',
      `${flags() === ['canvas.json', staleFile].sort().join()} ${read(join(nDir, 'README.md')).trim()} ${read(join(nDir, 'notes.md')).trim()} [${git(nRoot, 'status', '--porcelain', '--untracked-files=all').trim()}]`, 'true hand-written our notes []');
    const n2 = go();
    t('DS-1804 no source.json tracked, prepare again: still named, and not rendered again', `${n2.shadowed.map((s) => s.tree === nTree).join()} ${nRenders.length}`, 'true 1');
    t('DS-1804 no source.json tracked, unshadow: the branch\'s files are back, and none it tracks is taken away',
      `${unshadowDesigns(nRoot, DIR).restored.length} ${read(join(nDir, staleFile))} ${existsSync(join(nDir, sameFile))} ${existsSync(join(nDir, 'source.json'))} [${git(nRoot, 'status', '--porcelain').trim()}]`, '2 <h1>stale copy</h1> true false []');
    // The worktree an earlier setup unpacked around the stale copy is put right by the next prepare.
    unpackDesign(nRoot, DIR, 'DS-1300');
    const mixed = !isRef() && existsSync(join(nDir, 'source.json'));
    const n3 = unpackDesign(nRoot, DIR, 'DS-1300', { shadow: true });
    t('DS-1804 no source.json tracked: a folder already unpacked around the stale copy is shadowed', `${mixed} ${n3.state} ${n3.shadowed === nTree} ${isRef()}`, 'true fetched true true');
    unshadowDesigns(nRoot, DIR);
    put(join(nDir, staleFile), '<h1>edited here</h1>');
    const n4 = unpackDesign(nRoot, DIR, 'DS-1300', { shadow: true });
    t('DS-1804 no source.json tracked: a design file changed in this worktree is never overwritten', `${n4.shadowed ?? 'none'} ${read(join(nDir, staleFile))} [${flags()}]`, 'none <h1>edited here</h1> []');
  }
}
// The command line's renderDir: render with no --widths (each board once, at its drawn width), under the browser lock.
const lockStub = join(T, 'lock-stub.sh');
put(lockStub, `#!/bin/sh\nprintf '%s\\n' "$@" > '${join(T, 'lock-stub.args')}'\necho 'desk-design: rendered'\n`);
chmodSync(lockStub, 0o755);
const ul = renderUnderLock(join(hRoot, DIR, 'DS-1300'), { lock: lockStub });
t('DS-1291 AC6 prepare renders each board at its drawn width: render with no --widths, under the browser lock',
  `${ul.code} ${read(join(T, 'lock-stub.args')).trim().split('\n').join('|')}`, `0 browser|${process.execPath}|${BIN}|render|${join(hRoot, DIR, 'DS-1300')}`);
t('DS-1291 renderUnderLock: a lock that fails is its exit and output', JSON.stringify(renderUnderLock('x', { lock: join(T, 'no-such-lock.sh') }).code), '1');
// A Design-section link the ticket uses no board from needs no copy, so it never parks.
const usesNone = { key: 'DS-1303', text: '## Design\nhttps://claude.ai/design/p/nowhere\nThis ticket uses no board from it.\n' };
const nb1 = prepare(usesNone, { root: hRoot, dir: DIR, ref: 'origin/main', state: join(T, 'design-no-state'), refs: refsFor(usesNone.text, hRoot, DIR), renderDir: okRender });
t('DS-1291 prepare: a link the ticket uses no board from is not a missing design', `${nb1.park} ${nb1.fetched.length}`, 'null 0');
// AC7: no browser parks naming it and the Claude Design link.
const iRoot = clone('design-i');
const noBrowserRender = () => ({ code: 6, out: "desk-design: no browser to render the design with: chromium not found. Re-run desk-skills' ./install.sh to install desk's Playwright and its Chromium; until then park naming the missing browser and the Claude Design link https://claude.ai/design/p/refs1, and do not build from a guess\n" });
const i1 = prepare(hIssue, { root: iRoot, dir: DIR, ref: 'origin/main', state: DSTATE, refs: refsFor(onRefs.text, iRoot, DIR), renderDir: noBrowserRender });
t('DS-1291 AC7 prepare: no browser parks, naming it and the Claude Design link', `${i1.park?.startsWith('design not rendered, so no worker was spawned to build DS-1301 from a guess: no browser to render the design with: chromium not found')} ${i1.park?.includes('Its Claude Design link is https://claude.ai/design/p/refs1')} ${i1.park?.includes('until then')}`, 'true true false');
const iOther = prepare(hIssue, { root: iRoot, dir: DIR, ref: 'origin/main', state: DSTATE, refs: refsFor(onRefs.text, iRoot, DIR), renderDir: () => ({ code: 4, out: 'desk-design: not rendered: board "A" painted nothing' }) });
const unusedRenders = [];
const i2Root = clone('design-i2');
const unusedIssue = { key: 'DS-1303', text: '## Design\nhttps://claude.ai/design/p/refs1\nThis ticket uses no board from it.\n' };
const nb2 = prepare(unusedIssue, { root: i2Root, dir: DIR, ref: 'origin/main', state: DSTATE, refs: refsFor(unusedIssue.text, i2Root, DIR), renderDir: (abs) => { unusedRenders.push(abs); return noBrowserRender(); } });
t('DS-1291 prepare: a link the ticket uses no board from is not rendered, so no browser does not park it', `${nb2.park} ${unusedRenders.length}`, 'null 0');
t('DS-1291 AC6 prepare: any other render failure parks too, naming it and the link', [iOther.park?.startsWith('design not rendered, so no worker was spawned to build DS-1301 from a guess: docs/design/DS-1300/ did not render (not rendered: board "A" painted nothing)'), iOther.park?.includes('Its Claude Design link is https://claude.ai/design/p/refs1'), iOther.park?.includes('Once it renders (desk-design render), requeue DS-1301')].join(' '), 'true true true');
// AC8: a design on no ref, in no tracked copy and in no snapshot parks before any build, naming the ref, link and fetch error.
const nowhere = { key: 'DS-1302', text: '## Design\nhttps://claude.ai/design/p/nowhere\n', fields: { parent: { key: 'DS-1287', fields: { issuetype: { name: 'Epic' } } } } };
const n1 = prepare(nowhere, { root: iRoot, dir: DIR, ref: 'origin/main', state: join(T, 'design-no-state'), refs: refsFor(nowhere.text, iRoot, DIR), renderDir: okRender });
t('DS-1291 AC8 prepare: a design found nowhere parks, naming the ref it looked for and the link', `${n1.park?.includes('looked for refs/desk/designs/DS-1287')} ${n1.park?.includes('https://claude.ai/design/p/nowhere')} ${n1.park?.includes("origin's design refs hold no copy of it (fetched)")}`, 'true true true');
git(iRoot, 'remote', 'set-url', 'origin', join(T, 'no-such-origin.git'));
const n2 = prepare(nowhere, { root: iRoot, dir: DIR, ref: 'origin/main', state: join(T, 'design-no-state'), refs: refsFor(nowhere.text, iRoot, DIR), renderDir: okRender });
t('DS-1291 AC8 prepare: offline, the park names the fetch error', n2.park?.includes('fetching the design refs failed: '), true);
delete process.env.DESK_AUTOPILOT_STATE;
// AC5: the published designs a cloud prompt fetches; one whose folder the base tracks is read from there.
const jRoot = clone('design-j');
const jLinks = (ref) => JSON.stringify(publishedLinks(jRoot, onRefs.text, ref, { dir: DIR }));
t('DS-1291 AC5 publishedLinks: a design on a ref is named by its folder and ref', jLinks('origin/main'), JSON.stringify({ designs: [{ folder: 'DS-1300', ref: 'refs/desk/designs/DS-1300' }], dir: DIR, missing: [], error: null }));
{
  const gone = publishedLinks(jRoot, nowhere.text, 'origin/main', { dir: DIR });
  t('DS-1287 publishedLinks: a linked design no ref or base copy holds is missing, so the cloud start is refused', JSON.stringify([gone.designs, gone.missing]), JSON.stringify([[], ['https://claude.ai/design/p/nowhere']]));
  const wasDir = process.env.DESK_DESIGN_DIR;
  process.env.DESK_DESIGN_DIR = 'none';
  t('DS-1287 publishedLinks: a repo that saves no designs keeps nothing off the cloud', JSON.stringify(publishedLinks(jRoot, 'No UI.', 'origin/main')), JSON.stringify({ designs: [], dir: null, missing: [], error: null }));
  if (wasDir === undefined) delete process.env.DESK_DESIGN_DIR; else process.env.DESK_DESIGN_DIR = wasDir;
  t('DS-1287 publishedLinks: a link the ticket uses no board from is not missing', JSON.stringify(publishedLinks(jRoot, usesNone.text, 'origin/main', { dir: DIR, key: usesNone.key }).missing), '[]');}
put(join(jRoot, DIR, 'DS-1300/notes.md'), 'tracked\n'); put(join(jRoot, DIR, 'DS-1300/README.md'), 'hand-written\n'); git(jRoot, 'add', '-A'); git(jRoot, 'commit', '-q', '-m', 'track');
t('DS-1291 AC5 publishedLinks: a folder the base tracks only other files in is still fetched, naming them to keep',
  jLinks('HEAD'), JSON.stringify({ designs: [{ folder: 'DS-1300', ref: 'refs/desk/designs/DS-1300', keep: ['README.md', 'notes.md'] }], dir: DIR, missing: [], error: null }));
// C12: the session's unpack leaves a tracked README.md as the base has it, though the design holds one too.
{
  const step = designStep(publishedLinks(jRoot, onRefs.text, 'HEAD', { dir: DIR }).designs, DIR);
  const cmd = step.find((l) => l.includes('git archive')).match(/`([^`]+)`/)[1];
  t('DS-1291 C12 the published design holds a README.md of its own', treeFiles(jRoot, 'refs/desk/designs/DS-1300').includes('README.md'), true);
  execFileSync('sh', ['-c', cmd], { cwd: jRoot });
  t('DS-1291 C12 cloud unpack: the tracked README.md is not unpacked over, and the design is', `${read(join(jRoot, DIR, 'DS-1300/README.md'))}${json(join(jRoot, DIR, 'DS-1300/source.json')).url} ${git(jRoot, 'status', '--porcelain', '--untracked-files=no').trim()}`, 'hand-written\nhttps://claude.ai/design/p/refs1 ');
  git(jRoot, 'clean', '-fdq', '--', DIR);
}
put(join(jRoot, DIR, 'DS-1300/source.json'), JSON.stringify({ url: 'https://claude.ai/design/p/refs1' })); git(jRoot, 'add', '-A'); git(jRoot, 'commit', '-q', '-m', 'save');
t('DS-1291 AC5 publishedLinks: a design saved on the base is not unpacked over', jLinks('HEAD'), JSON.stringify({ designs: [], dir: DIR, missing: [], error: null }));
t('DS-1291 AC5 publishedLinks: a ticket linking no design names none', JSON.stringify(publishedLinks(jRoot, 'No UI.', 'origin/main', { dir: DIR }).designs), '[]');

// ---- the command line, reading config §2 Design canvases directory ----
const r6 = repo('r6');
put(join(T, 'config.md'), '## 2. Paths\n| Field | Value |\n|---|---|\n| Design canvases directory | `design/canvases/` |\n');
const env = { ...process.env, DESK_CONFIG: join(T, 'config.md') };
delete env.DESK_DESIGN_DIR;
const run = (...args) => spawnSync('node', [BIN, ...args], { cwd: r6, env, encoding: 'utf8' });
const cli = run('save', s1, '--key', 'DS-80', '--url', URL1, '--version', '7');
t('cli save: exit 0', cli.status, 0);
t('cli save: into the configured directory', cli.stdout.includes('saved: design/canvases/DS-80/'), true);
t('cli save: prints the Design line', cli.stdout.includes(`design: ${URL1} · design/canvases/DS-80/`), true);
t('cli save: warns about the remote font', cli.stdout.includes('remote: https://fonts.googleapis.com'), true);
t('cli status: newer exits 3', run('status', join(r6, 'design/canvases/DS-80'), '--version', '9').status, 3);
put(join(T, 'DS-81.md'), `# DS-81\n\n## Design\n${URL1.replace('abc123', 'zzz')}\n`);
const chk = run('check', join(T, 'DS-81.md'));
t('cli check: blocking exits 1', chk.status, 1);
t('cli check: prints a blocking line', chk.stdout.startsWith('blocking: design: DS-81'), true);
// With Tracker none a slug's text is its ticket file under the state directory, never desk-jira.
put(join(T, 'none.md'), '## 4. Tracker\n| Field | Value |\n|---|---|\n| Tracker | `none` |\n');
put(join(T, 'state', 'tickets', 'fix-login.md'), `# fix-login\n\n## Design\n${URL1.replace('abc123', 'yyy')}\n`);
const runNone = (...args) => spawnSync('node', [BIN, ...args], { cwd: r6, env: { ...env, DESK_CONFIG: join(T, 'none.md'), DESK_AUTOPILOT_STATE: join(T, 'state') }, encoding: 'utf8' });
const slug = runNone('check', 'fix-login');
t('cli check: a slug reads its ticket file', slug.status === 1 && slug.stdout.startsWith('blocking: design: fix-login'), true);
const nofile = runNone('check', 'no-such-ticket');
t('cli check: a slug with no ticket file says so', nofile.status === 2 && nofile.stderr.includes('no ticket file'), true);
t('cli save: a key with .. is refused', run('save', s1, '--key', 'a..b').status, 2);
t('cli save: --boards before --key is a usage error', run('save', s1, '--boards', 'x', '--key', 'DS-82').status, 2);

// --boards names a board by its title, commas and all, or its file name, and refuses a name
// matching no board.
const LEVERS = 'Opening Levers, home-screen line';
const commaSnap = (name, titles) => {
  const d = join(T, name);
  put(join(d, 'project/canvas.json'), JSON.stringify({ boards: titles.map((title, i) => ({ title, width: 390 + i, file: `b${i}.dc.html` })) }));
  titles.forEach((_, i) => put(join(d, `project/b${i}.dc.html`), `<main>${i}</main>`));
  return d;
};
const COMMA_URL = 'https://claude.ai/design/p/comma1';
const writeBoards = (d, boards) => spawnSync('node', [BIN, 'write', d, '--url', COMMA_URL, '--version', '1', '--key', 'DS-1', '--boards', boards], { encoding: 'utf8' });
const boardsOf = (d) => JSON.stringify(json(join(d, 'source.json')).tickets.find((x) => x.key === 'DS-1').boards);
const cw1 = commaSnap('comma-1', [LEVERS, 'Main', 'Other']);
t('DS-659 AC1 write: a title with a comma is recorded whole', `${writeBoards(cw1, LEVERS).status} ${boardsOf(cw1)}`, `0 ${JSON.stringify([LEVERS])}`);
t('DS-659 AC1 write: beside another board', `${writeBoards(cw1, `${LEVERS},Main`).status} ${boardsOf(cw1)}`, `0 ${JSON.stringify([LEVERS, 'Main'])}`);
t('DS-659 AC1 write: the README lists it with its width', read(join(cw1, 'README.md')).includes(`| DS-1 | ${LEVERS} (390px), Main (391px) |`), true);
t('DS-659 AC2 write: a file name records its board\'s title', `${writeBoards(cw1, 'b0.dc.html, b2.dc.html').status} ${boardsOf(cw1)}`, `0 ${JSON.stringify([LEVERS, 'Other'])}`);
const cw3 = commaSnap('comma-3', [LEVERS, 'Main']);
const cw3r = writeBoards(cw3, 'Opening Levers');
t('DS-659 AC3 write: a name matching no board exits 2, writing nothing', `${cw3r.status} ${existsSync(join(cw3, 'source.json'))}`, '2 false');
t('DS-659 AC3 write: lists the canvas\'s boards', cw3r.stderr.includes('no board named "Opening Levers"') && cw3r.stderr.includes(`board: ${LEVERS} (b0.dc.html)`) && cw3r.stderr.includes('board: Main (b1.dc.html)'), true);
const cs = commaSnap('comma-save', [LEVERS, 'Main']);
const csr = run('save', cs, '--key', 'DS-2', '--url', COMMA_URL, '--version', '1', '--boards', 'b1.dc.html');
t('DS-659 AC2 save: a file name records its board\'s title', `${csr.status} ${JSON.stringify(json(join(r6, 'design/canvases/DS-2/source.json')).tickets[0].boards)}`, '0 ["Main"]');
const r659 = repo('r659');
const csBad = spawnSync('node', [BIN, 'save', cs, '--key', 'DS-3', '--url', COMMA_URL, '--version', '1', '--boards', 'Nope'], { cwd: r659, env, encoding: 'utf8' });
t('DS-659 AC3 save: a name matching no board exits 2, saving nothing', `${csBad.status} ${csBad.stderr.includes('board: Main (b1.dc.html)')} ${existsSync(join(r659, 'design'))}`, '2 true false');
const cmpBad = await compare(join(r6, 'design/canvases/DS-2'), { chromium: null, storybook: join(T, 'nothing'), out: join(T, 'shots-659'), boards: 'Nope' }).then(() => 'no error', (e) => `${e.code} ${e.message.includes(`board: ${LEVERS} (b0.dc.html)`)}`);
t('DS-659 AC3 compare: a name matching no board exits 2, writing nothing', `${cmpBad} ${existsSync(join(T, 'shots-659'))}`, '2 true false');
const cmpCliBad = spawnSync('node', [BIN, 'compare', join(r6, 'design/canvases/DS-2'), '--storybook', join(T, 'nothing'), '--out', join(T, 'shots-659-cli'), '--boards', 'Nope'], { env: { ...env, DESK_HOME: join(T, 'no-desk-home'), DESK_PLAYWRIGHT: '' }, encoding: 'utf8' });
t('DS-659 AC3 compare cli: refuses the name before loading Playwright, so exits 2 with none installed', `${cmpCliBad.status} ${cmpCliBad.stderr.includes(`board: ${LEVERS} (b0.dc.html)`)} ${existsSync(join(T, 'shots-659-cli'))}`, '2 true false');
const cw4 = commaSnap('comma-4', ['A', 'B']);
t('DS-659 AC4 write: titles with no commas still split on them', `${writeBoards(cw4, 'A,B').status} ${boardsOf(cw4)}`, '0 ["A","B"]');
const runState = (...args) => spawnSync('node', [BIN, ...args], { cwd: r6, env: { ...env, DESK_AUTOPILOT_STATE: join(T, 'cli-import-state') }, encoding: 'utf8' });
put(join(T, 'downloads', 'cli.html'), '<h1>cli</h1>');
const cliImp = runState('import', join(T, 'downloads', 'cli.html'), '--url', 'https://claude.ai/artifact/CLI1', '--epic', 'KAN-1', '--key', 'KAN-2');
t('cli import: exit 0, naming the snapshot', `${cliImp.status} ${cliImp.stdout.startsWith(`imported: ${join(T, 'cli-import-state/designs/KAN-1')} (version `)}`, '0 true');
put(join(T, 'downloads', 'cli-linked.html'), '<img src="https://cdn.example.com/a.png">');
const cliBad = runState('import', join(T, 'downloads', 'cli-linked.html'), '--url', 'https://claude.ai/artifact/CLI2', '--key', 'KAN-3');
t('cli import: a page that loads a URL exits 4, naming it', `${cliBad.status} ${cliBad.stderr.includes('it loads https://cdn.example.com/a.png')}`, '4 true');
put(join(T, 'downloads', 'cli-min.html'), '<script type="module">import{a}from"https://x/m.js";export*from"https://x/o.js"</script>');
const cliMin = runState('import', join(T, 'downloads', 'cli-min.html'), '--url', 'https://claude.ai/artifact/CLI3', '--key', 'KAN-4');
t('cli import: a minified module import is a load, so the page is refused', `${cliMin.status} ${cliMin.stderr.includes('it loads https://x/m.js')}`, '4 true');
t('cli import: no --key is a usage error', runState('import', join(T, 'downloads', 'cli.html'), '--url', 'https://claude.ai/artifact/CLI1').status, 2);

// ---- render: the plan, and the widths a ticket asks for ----
const drawn = [{ name: 'Test 390', width: 390 }, { name: 'Test 960', width: 960 }];
const plan = renderPlan(drawn);
t('AC3 plan: each board once, at the width it was drawn for', plan.shots.map((s) => `${s.board}@${s.width}:${s.drawn}`).join(' '), 'Test 390@390:true Test 960@960:true');
t('plan: screens/<board>@<width>.png', plan.shots[0].file, 'screens/test-390@390.png');
const asked = renderPlan(drawn, [390, 1280]);
t('AC4 plan: each board also at each width asked for', asked.shots.map((s) => `${s.screen}@${s.width}:${s.drawn}`).join(' '), 'test-390@390:true test-390@1280:false test-960@390:false test-960@960:true test-960@1280:false');
t('AC4 plan: each width names the boards drawn at it and those not drawn by the designer', asked.widths.map((w) => `${w.width}${w.asked ? '*' : ''}:${w.drawn.join('+') || '-'}/${w.not_drawn.join('+') || '-'}`).join(' '), '390*:Test 390/Test 960 960:Test 960/- 1280*:-/Test 390+Test 960');
t('parseWidths: commas, spaces and px, ascending and once each', parseWidths('1280px, 390 390').join(' '), '390 1280');
t('parseWidths: none given is none', parseWidths(undefined).length, 0);
t('parseWidths: a width that is not whole pixels exits 2', throws(() => parseWidths('390,wide')), '2:--widths takes widths in pixels, not wide');
t('screenNames: a clash is numbered', screenNames([{ name: 'Home' }, { name: 'home' }, { name: '!!' }]).join(' '), 'home home-2 board');
t('screenNames: a number never reuses another board\'s name', screenNames([{ name: 'Home' }, { name: 'home' }, { name: 'Home 2' }]).join(' '), 'home home-2 home-2-2');
const scr = { version: '7', images: [] };
t('merge: a screens record a saved folder still holds is dropped', mergeSource({ url: URL1, screens: scr }, { url: URL1, version: '7', tickets: [] }).screens, undefined);
t('README: lists no screens', readme({ url: URL1, version: '7', fetched_at: 'x', tickets: [], boards: drawn, screens: scr }).includes('## Screens'), false);

// ---- estimate: the uploads a saved canvas's PR needs, and the time at the pace ----
const boardsN = (n) => Array.from({ length: n }, (_, i) => ({ name: `Board ${i + 1}`, width: 1280 }));
const eleven = { url: URL1, version: '7', tickets: [{ key: 'DS-90', boards: [] }, { key: 'DS-91', boards: ['Board 1', 'Board 2'] }], boards: boardsN(11) };
const e11 = uploadEstimate(eleven, { key: 'DS-90', themeCount: 2 });
t('AC1 estimate: 11 boards × 2 themes is 22 uploads', `${e11.boards} ${e11.themes} ${e11.uploads}`, '11 2 22');
t('AC1 estimate: the time is the slower of 6 a minute and 300 an hour', Math.round(e11.minutes * 10) / 10, 4.4);
t('AC1 estimate: the line states count and time', estimateLines(e11, { key: 'DS-90' }).join(' | '), 'uploads: 22 (11 boards × 2 themes), about 5 minutes at 6 a minute and 300 an hour');
t('estimate: a ticket naming boards counts only those', uploadEstimate(eleven, { key: 'DS-91', themeCount: 2 }).uploads, 4);
t('estimate: no themes counts one', uploadEstimate(eleven, { key: 'DS-90', themeCount: 0 }).uploads, 11);
const e99 = uploadEstimate(eleven, { key: 'DS-99', themeCount: 2 });
t('estimate: a ticket source.json does not list yet counts every board', `${e99.uploads} ${e99.unlisted}`, '22 true');
t('estimate: an unlisted ticket gets a note line', estimateLines(e99, { key: 'DS-99' })[1], 'note: DS-99 is not among the tickets source.json lists yet, so every board is counted');
t('estimate: a listed ticket gets no note line', estimateLines(e11, { key: 'DS-90' }).length, 1);
const big = uploadEstimate({ ...eleven, boards: boardsN(151) }, { key: 'DS-90', themeCount: 2 });
t('AC2 estimate: 302 uploads is over an hour', `${big.over} ${Math.round(big.minutes)}`, 'true 60');
t('AC2 estimate: the flag suggests splitting by board', estimateLines(big, { key: 'DS-90' })[1], 'flag: over an hour to upload: split DS-90 by board, at most 150 boards per ticket');
t('estimate: exactly 300 uploads is not over an hour', uploadEstimate({ ...eleven, boards: boardsN(150) }, { key: 'DS-90', themeCount: 2 }).over, false);
const drawnDark = { ...eleven, boards: [...boardsN(11), ...boardsN(11).map((b) => ({ ...b, name: `${b.name} dark` }))] };
t('estimate: a board drawn as another\'s dark theme stitches into it', `${uploadEstimate(drawnDark, { key: 'DS-90', themeCount: 2 }).boards} ${uploadEstimate(drawnDark, { key: 'DS-90', themeCount: 2 }).uploads}`, '11 22');
t('estimate: a drawn dark board is a second theme with §5 Themes unset', uploadEstimate(drawnDark, { key: 'DS-90', themeCount: 0 }).uploads, 22);
t('estimate: a ticket naming a board and its dark board counts one board', uploadEstimate({ ...drawnDark, tickets: [{ key: 'DS-92', boards: ['Board 1', 'Board 1 dark'] }] }, { key: 'DS-92', themeCount: 0 }).uploads, 2);
t('estimate: two boards with one title stitch as two', uploadEstimate({ ...eleven, boards: [{ name: 'Checkout' }, { name: 'Checkout' }] }, { key: 'DS-90', themeCount: 0 }).uploads, 2);
t('estimate: a ticket naming a title two boards share counts both', uploadEstimate({ ...eleven, boards: [{ name: 'Checkout' }, { name: 'Checkout' }, { name: 'Basket' }], tickets: [{ key: 'DS-93', boards: ['Checkout'] }] }, { key: 'DS-93', themeCount: 2 }).uploads, 4);
t('estimate: a ticket naming a title no board has counts it once', uploadEstimate({ ...eleven, tickets: [{ key: 'DS-94', boards: ['Board 1', 'Gone'] }] }, { key: 'DS-94', themeCount: 0 }).uploads, 2);
t('estimate: a dark board matches its board whatever the case', uploadEstimate({ ...eleven, boards: [{ name: 'Order summary' }, { name: 'Order Summary dark' }] }, { key: 'DS-90', themeCount: 0 }).uploads, 2);
t('estimate: a deck has no boards to stitch', estimateLines(uploadEstimate({ url: URL1, tickets: [], boards: [] }))[0], 'uploads: none: this canvas has no boards to stitch (a deck or a single page)');
const th = (row) => {
  const f = join(T, `th-${row.length}.md`);
  put(f, `## 5. Conventions\n| Field | Value |\n|---|---|\n${row ? `| Themes | ${row} |\n` : ''}`);
  const r = spawnSync('node', ['--input-type=module', '-e', `import { themes } from ${JSON.stringify(BIN)}; console.log(themes().length)`], { env: { ...process.env, DESK_CONFIG: f }, encoding: 'utf8' });
  return (r.stdout || r.stderr).trim();
};
t('themes: unset is one look', th(''), '0');
t('themes: the TODO template is one look', th('`TODO`'), '0');
t('themes: the row', th('`light` `dark`'), '2');
t('themes: none is one look', th('`none`'), '0');
const est = join(T, 'est'); put(join(est, 'source.json'), JSON.stringify(eleven));
const thCfg = join(T, 'th-cli.md'); put(thCfg, '## 5. Conventions\n| Field | Value |\n|---|---|\n| Themes | `light` `dark` |\n');
const estCli = spawnSync('node', [BIN, 'estimate', est, '--key', 'DS-90'], { env: { ...process.env, DESK_CONFIG: thCfg }, encoding: 'utf8' });
t('AC1 cli estimate: reads config §5 Themes', `${estCli.status} ${estCli.stdout.trim()}`, '0 uploads: 22 (11 boards × 2 themes), about 5 minutes at 6 a minute and 300 an hour');
t('cli estimate: no saved canvas exits 2', spawnSync('node', [BIN, 'estimate', join(T, 'nowhere')], { env: { ...process.env, DESK_CONFIG: thCfg }, encoding: 'utf8' }).status, 2);

// AC1: a save holds the boards' HTML, its assets and source.json, and no screens/; a re-save of a
// folder an earlier desk-design rendered into removes the screens and their record.
const r7 = repo('r7');
const s7 = save(s1, { root: r7, dir: DIR, tickets: [{ key: 'DS-52', boards: [] }], url: URL1, version: '7' });
const d7 = join(r7, DIR, 'DS-52');
t('AC1 save: no screens/ folder and no screens record', `${existsSync(join(d7, 'screens'))} ${s7.files.some((f) => f.startsWith('screens'))} ${'screens' in json(join(d7, 'source.json'))}`, 'false false false');
t('AC1 save: the boards\' HTML and source.json', `${s7.files.some((f) => /\.html$/.test(f))} ${existsSync(join(d7, 'source.json'))}`, 'true true');
put(join(d7, 'screens/admin-390@390.png'), 'PNG');
// A folder an older desk-design rendered into lists its screens in source.json; writeRecord drops that field, so the record is written directly.
put(join(d7, 'source.json'), JSON.stringify({ ...json(join(d7, 'source.json')), screens: { version: '7', images: [{ board: 'Admin 390', screen: 'admin-390', width: 390, file: 'screens/admin-390@390.png', drawn: true }] } }));
save(s1, { root: r7, dir: DIR, tickets: [{ key: 'DS-52', boards: [] }], url: URL1, version: '7' });
t('AC1 re-save, same version: old screens removed', `${existsSync(join(d7, 'screens'))} ${'screens' in json(join(d7, 'source.json'))}`, 'false false');

// AC4: no browser to render with exits 6 naming it and the Claude Design link, writing nothing.
const noBrowser = { launch: async () => { throw new Error("browserType.launch: Executable doesn't exist at /pw/chromium/chrome\n╔══ Looks like Playwright was just installed ══╗"); } };
const nb = await render(d7, { chromium: noBrowser }).then(() => 'no error', (e) => `${e.code}:${e.message}`);
t('AC5 render: no browser exits 6', nb.split(':')[0], '6');
t('AC5 render: names the missing browser and the Claude Design link, and says not to guess', [nb.includes("Executable doesn't exist at /pw/chromium/chrome"), nb.includes(`park naming the missing browser and the Claude Design link ${URL1}`), nb.includes('do not build from a guess')].join(' '), 'true true true');
t('AC5 render: nothing written', existsSync(join(d7, 'screens')), false);

// A screen is never written over an image the design loads under the same name.
const rClash = repo('rClash');
const sClash = snapshot(join(T, 'sClash'));
put(join(sClash, 'project/admin-390.dc.html'), '<script src="support.js"></script><img src="../screens/admin-390@390.png">');
put(join(sClash, 'screens/admin-390@390.png'), 'PNG');
save(sClash, { root: rClash, dir: DIR, tickets: [{ key: 'DS-91', boards: [] }], url: URL1, version: '1' });
const dClash = join(rClash, DIR, 'DS-91');
const clash = await render(dClash, { chromium: noBrowser }).then(() => 'no error', (e) => `${e.code}:${e.message}`);
t('AC3 render: refuses to write a screen over a file of the design\'s own, naming it', `${clash.split(':')[0]} ${clash.includes('would be written over screens/admin-390@390.png')}`, '2 true');
t('AC3 render: and the design\'s file is untouched', readFileSync(join(dClash, 'screens/admin-390@390.png'), 'utf8'), 'PNG');

// ---- a Slides deck: deck.json and slides/<id>.html (fixtures/design-pm2, from the Prana Motion deck) ----
const FIX = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'design-pm2');
const DECK_URL = 'https://claude.ai/artifact/2v9EQUrnCJgQeRNhEBUK53';
const CANVAS_URL = 'https://claude.ai/artifact/MEzqmgF7kAduPcxbu8djtL';
const IMG1 = '332b39fd4f1032005551b3ba94a0e8ec';
const IMG2 = 'f84d5011663f37917b13022bf265557f';
// A 1x1 PNG stands in for each image: the snapshot holds it under its asset id, with no extension.
const DOT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const deckSnap = join(T, 'deck-snap');
cpSync(join(FIX, 'deck'), deckSnap, { recursive: true });
for (const id of [IMG1, IMG2]) put(join(deckSnap, `_blob/${id}`), DOT);
// The real deck's images also set object-position; one here has only its data-crop, off-centre.
const gapsAt = join(deckSnap, 'project/slides/gaps.html');
const gapsHtml = read(gapsAt);
const IMG2_TAG = `${IMG2}" alt="Sarah Pritchard home page" data-crop="1 50% 0%" style="object-position:50% 0%;`;
t('deck fixture: the second gaps image has its crop in both places', gapsHtml.includes(IMG2_TAG), true);
put(gapsAt, gapsHtml.replace(IMG2_TAG, `${IMG2}" alt="Sarah Pritchard home page" data-crop="1 30% 70%" style="`));
const cd = collect(deckSnap);
t('deck collect: a deck, its slides in deck.json order', `${cd.kind} ${cd.deck} ${cd.slides.join(',')}`, 'deck project/deck.json short,who,gaps');
t('deck collect: deck.json, every slide and each image', cd.files.join(' '),
  `project/assets/${IMG1}.png project/assets/${IMG2}.png project/deck.json project/slides/gaps.html project/slides/short.html project/slides/who.html`);
t('deck collect: its font faces are remote', cd.remote.length, 2);
t('deck collect: nothing missing', cd.missing.join(' | '), '');
const rD = repo('rD');
const sd = save(deckSnap, { root: rD, dir: DIR, tickets: [{ key: 'PM-3', boards: [] }], epic: 'PM-2', url: DECK_URL, version: '1792850658-97df', now: '2026-11-07T10:00:00Z' });
const dd = join(rD, DIR, 'PM-2');
t('AC1 deck save: under the epic', sd.path, 'docs/design/PM-2/');
t('AC1 deck save: deck.json, every slide, every image, the viewer', sd.files.join(' '),
  `index.html project/assets/${IMG1}.png project/assets/${IMG2}.png project/deck.json project/slides/gaps.html project/slides/short.html project/slides/who.html`);
t('AC1 deck save: every file is on disk', sd.files.every((f) => existsSync(join(dd, f))), true);
t('AC1 deck save: the images are the snapshot\'s bytes', readFileSync(join(dd, `project/assets/${IMG1}.png`)).equals(DOT), true);
t('AC1 deck save: a slide points at its saved image', read(join(dd, 'project/slides/gaps.html')).includes(`src="../assets/${IMG1}.png"`), true);
const dsrc = json(join(dd, 'source.json'));
t('AC1 deck save: source.json records the kind and the slides', `${dsrc.kind} ${dsrc.slides.join(',')} ${dsrc.url} ${dsrc.version}`, `deck short,who,gaps ${DECK_URL} 1792850658-97df`);
const drm = read(join(dd, 'README.md'));
t('AC1 deck save: README names the source URL and version', drm.includes(`<${DECK_URL}>, version 1792850658-97df`), true);
t('AC1 deck save: README says how to read it and lists the slides', `${drm.startsWith('# Slides deck PM-2')} ${drm.includes('Open index.html')} ${drm.includes('## Slides\n\n1. short\n2. who\n3. gaps')}`, 'true true true');
t('DS-658 AC4 deck save: its opening line is unchanged', drm.includes('\nOpen index.html from this folder: every slide in order at 1920×1080, offline, with its speaker notes hidden.\n'), true);
const viewer = read(join(dd, 'index.html'));
t('AC2 deck viewer: every slide in deck.json order', [...viewer.matchAll(/data-slide="([^"]+)"/g)].map((m) => m[1]).join(','), 'short,who,gaps');
t('AC2 deck viewer: each frame is 1920×1080', viewer.includes('.frame{width:1920px;height:1080px'), true);
t('AC2 deck viewer: speaker notes are hidden', viewer.includes('section aside{display:none}') && viewer.includes('<aside>The site’s first job'), true);
t('AC2 deck viewer: images load from the saved folder', viewer.includes(`src="project/assets/${IMG2}.png"`) && !viewer.includes('/_blob/'), true);
t('AC2 deck viewer: the deck\'s fonts are linked', viewer.includes('<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Newsreader'), true);
t('AC3 deck viewer: a data-crop image keeps its focal point', viewer.includes(`data-crop="1 50% 0%" style="object-position:50% 0%;`), true);
t('AC3 deck viewer: an image with only a data-crop gets it as object-position', viewer.includes(`data-crop="1 30% 70%" style="object-position:30% 70%;width:440px`), true);
t('AC3 applyCrops: a style with no object-position gets the crop\'s', applyCrops('<img src="a.png" data-crop="1.4 30% 70%" style="width:10px">'), '<img src="a.png" data-crop="1.4 30% 70%" style="object-position:30% 70%;width:10px">');
t('AC3 applyCrops: an image with no style gets one', applyCrops("<img data-crop='1 0% 100%' src=a.png>"), "<img data-crop='1 0% 100%' src=a.png style=\"object-position:0% 100%;\">");
t('AC3 applyCrops: an object-position already set is kept', applyCrops('<img data-crop="1 10% 10%" style="object-position: 50% 0%">'), '<img data-crop="1 10% 10%" style="object-position: 50% 0%">');
t('deck render: refused, naming the viewer', (await render(dd, { chromium: null }).then(() => 'no error', (e) => `${e.code}:${e.message.includes('open its index.html')}`)), '2:true');
const dd2 = save(deckSnap, { root: rD, dir: DIR, tickets: [{ key: 'PM-4', boards: [] }], url: DECK_URL, version: '1792850658-97df' });
t('deck save: a second ticket reuses the folder', `${dd2.path} ${dd2.reused} ${json(join(dd, 'source.json')).tickets.map((x) => x.key).join(' ')}`, 'docs/design/PM-2/ true PM-3 PM-4');
const missingSlide = join(T, 'deck-missing');
cpSync(deckSnap, missingSlide, { recursive: true });
rmSync(join(missingSlide, 'project/slides/who.html'));
t('deck save: a slide deck.json orders but the snapshot lacks exits 4, naming it', throws(() => save(missingSlide, { root: repo('rDm'), dir: DIR, tickets: [{ key: 'PM-3', boards: [] }], url: DECK_URL, version: '1' })).startsWith('4:not saved'), true);
t('deck collect: the missing slide is named', collect(missingSlide).missing.join(' '), 'slide who (deck.json orders it: read project/slides/who.html from the artifact)');
const cliW = spawnSync('node', [BIN, 'write', deckSnap, '--url', DECK_URL, '--version', '1792850658-97df', '--epic', 'PM-2', '--key', 'PM-3'], { encoding: 'utf8' });
t('deck write: a snapshot records its kind', `${cliW.status} ${json(join(deckSnap, 'source.json')).kind}`, '0 deck');

// AC4: a deck saved on the base is no blocking finding; AC5: a page is advisory; an unknown kind blocks.
git(rD, 'add', '-f', '-A', '--', DIR); git(rD, 'commit', '-q', '-m', 'deck');
const pmIssue = (desc) => ({ key: 'PM-3', fields: { description: desc, parent: { key: 'PM-2', fields: { issuetype: { name: 'Epic', hierarchyLevel: 1 } } } } });
t('AC4 deck check: a saved deck named in the Design section is clean', checkTicket(pmIssue(`h2. Design\n${DECK_URL} · docs/design/PM-2/`), { root: rD, dir: DIR, ref: 'main' }).length, 0);
t('AC4 deck check: a saved deck not named is advisory, not blocking', checkTicket(pmIssue(`h2. Design\n${DECK_URL}`), { root: rD, dir: DIR, ref: 'main' }).map((f) => f.severity).join(' '), 'advisory');
t('kindOfFiles: a hand-made deck with no kind recorded', `${kindOfFiles(['x/deck.json', 'x/index.html'])} ${kindOfFiles(['x/project/canvas.json'])} ${kindOfFiles(['x/project/index.html'])} ${kindOfFiles(['x/README.md'])}`, 'deck canvas page null');
const kst = join(T, 'kind-state');
cpSync(join(FIX, 'canvas'), join(kst, 'designs/PM-2c'), { recursive: true });
put(join(kst, 'designs/PM-2c/source.json'), JSON.stringify({ url: CANVAS_URL, version: '1792843406-fc94' }));
put(join(kst, 'designs/PAGE/source.json'), JSON.stringify({ url: 'https://claude.ai/artifact/PAGE9', version: '1', kind: 'page' }));
put(join(kst, 'designs/PAGE/project/index.html'), '<h1>a page</h1>');
const canvasSnap = checkTicket(pmIssue(`h2. Design\n${CANVAS_URL}`), { root: r5, dir: DIR, state: kst });
t('AC5 check: a snapshotted canvas is advisory, saved from there', `${canvasSnap.map((f) => f.severity).join(' ')} ${canvasSnap[0]?.message.endsWith('so the worker saves it from there')}`, 'advisory true');
const pageSnap = checkTicket(pmIssue('h2. Design\nhttps://claude.ai/artifact/PAGE9'), { root: r5, dir: DIR, state: kst });
t('AC5 check: an artifact that is neither a canvas nor a deck is advisory', `${pageSnap.map((f) => f.severity).join(' ')} ${pageSnap[0]?.message.includes('a single page rather than a canvas or deck, so it does not block')}`, 'advisory true');
t('AC5 check: a link with no saved copy and no snapshot is of unknown kind, so blocking', checkTicket(pmIssue('h2. Design\nhttps://claude.ai/artifact/UNKNOWN1'), { root: r5, dir: DIR, state: kst }).map((f) => f.severity).join(' '), 'blocking');

// ---- render in a real browser: desk's own Playwright, skipped where it is not installed ----
// A failure instead under DESK_REQUIRE_PLAYWRIGHT=1 (CI, which installs it).
const pw = findPlaywright();
if (!pw.entry) {
  const why = `no desk Playwright (tried ${pw.tried.join(', ')})`;
  if (process.env.DESK_REQUIRE_PLAYWRIGHT === '1') t('render in a browser: DESK_REQUIRE_PLAYWRIGHT=1 needs desk Playwright', why, 'installed');
  else console.log(`SKIP render in a browser: ${why}`);
} else {
  const { chromium } = await importPlaywright(pw);
  // Boards that paint from a local stylesheet and font, as a saved canvas does, with no network.
  // Only the 960 board loads img/b960.svg, so its failure comes after the 390 board's shots.
  const canvasAt = (name) => {
    const s = join(T, name);
    put(join(s, 'project/canvas.json'), JSON.stringify({ boards: [
      { title: 'Test 390', width: 390, file: 'test-390.dc.html' }, { title: 'Test 960', width: 960, file: 'test-960.dc.html' }] }));
    for (const w of [390, 960]) put(join(s, `project/test-${w}.dc.html`), `<!doctype html><link rel="stylesheet" href="styles/app.css"><main>Board ${w}${w === 960 ? '<img src="img/b960.svg">' : ''}</main>`);
    put(join(s, 'project/styles/app.css'), "@font-face { font-family: T; src: url('../fonts/T.woff2'); } main { font-family: T; height: 600px; background: #234; color: #fff; }");
    put(join(s, 'project/fonts/T.woff2'), 'FONT');
    put(join(s, 'project/img/b960.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="red"/></svg>');
    const r = repo(`${name}-repo`);
    return join(r, save(s, { root: r, dir: DIR, tickets: [{ key: 'DS-52', boards: [] }], url: URL1, version: '3' }).path);
  };
  const good = canvasAt('rg');
  const savedFiles = { source: read(join(good, 'source.json')), readme: read(join(good, 'README.md')) };
  const out = await render(good, { chromium, now: '2026-10-18T10:00:00Z' });
  t('AC3 render: each board once, at the width it was drawn for', out.images.map((s) => `${s.screen}@${s.width}:${s.drawn}`).join(' '), 'test-390@390:true test-960@960:true');
  const png = readFileSync(join(good, 'screens/test-960@960.png'));
  t('render: a PNG on disk', png.subarray(1, 4).toString(), 'PNG');
  t('render: at the width', png.readUInt32BE(16), 960);
  t('AC3 render: screens.json lists the images', renderedScreens(good)?.images.map((s) => s.file).join(' '), 'screens/test-390@390.png screens/test-960@960.png');
  t('AC3 render: the screens are git-ignored', ['screens/test-390@390.png', 'screens/screens.json', 'screens/.gitignore'].map((f) => spawnSync('git', ['check-ignore', '-q', f], { cwd: good }).status).join(' '), '0 0 0');
  t('AC3 render: source.json and the README are left as saved', read(join(good, 'source.json')) === savedFiles.source && read(join(good, 'README.md')) === savedFiles.readme, true);
  const first = out.images.map((s) => readFileSync(join(good, s.file)));
  await render(good, { chromium });
  t('AC6 render: the same design rendered twice gives identical screenshots', out.images.every((s, i) => readFileSync(join(good, s.file)).equals(first[i])), true);
  const wide = await render(good, { chromium, widths: [390, 1280] });
  t('AC4 render: the widths asked for as well, labelled not drawn', wide.images.map((s) => `${s.screen}@${s.width}:${s.drawn}`).join(' '), 'test-390@390:true test-390@1280:false test-960@390:false test-960@960:true test-960@1280:false');
  t('AC4 render: a width asked for is at that width', readFileSync(join(good, 'screens/test-960@1280.png')).readUInt32BE(16), 1280);
  await render(good, { chromium });
  t('render: a render replaces the screens an earlier one wrote', existsSync(join(good, 'screens/test-960@1280.png')), false);
  put(join(good, 'screens/own.png'), 'PNG');
  await render(good, { chromium });
  // save keeps the whole design directory in info/exclude (designs live on refs/desk/designs), so git
  // ignores own.png whatever render writes: what render must not do is list it in its own .gitignore.
  t('render: an image of the design\'s own in screens/ survives a render and its .gitignore leaves it out', `${existsSync(join(good, 'screens/own.png'))} ${read(join(good, 'screens/.gitignore')).split('\n').includes('/own.png')}`, 'true false');
  rmSync(join(good, 'screens/own.png'));

  // A missing asset fails the render naming board and file, and writes nothing: the earlier
  // board's shots succeed first, and the previous render's screens stay as they were.
  const broken = canvasAt('rb');
  await render(broken, { chromium, now: '2026-10-18T09:00:00Z' });
  // A re-render writes the same bytes, so the file's mtime is what shows whether it was written.
  const before = { record: read(join(broken, 'screens/screens.json')), png: statSync(join(broken, 'screens/test-390@390.png')).mtimeMs };
  rmSync(join(broken, 'project/img/b960.svg'));
  const err = await render(broken, { chromium }).then(() => 'no error', (e) => `${e.code}:${e.message}`);
  t('render: a missing asset fails with exit 4', err.startsWith('4:not rendered: board "Test 960"'), true);
  t('render: the asset is named', err.includes('project/img/b960.svg (HTTP 404)'), true);
  t('render: no image written', statSync(join(broken, 'screens/test-390@390.png')).mtimeMs === before.png && read(join(broken, 'screens/screens.json')) === before.record, true);
  const fresh = canvasAt('rf');
  rmSync(join(fresh, 'project/img/b960.svg'));
  await render(fresh, { chromium }).catch(() => null);
  t('render: a first render that fails leaves no screens', existsSync(join(fresh, 'screens')), false);
  const cliR = run('render', good, '--widths', '1280');
  t('AC4 cli render: exit 0, labelling drawn widths and the ones asked for', `${cliR.status} ${cliR.stdout.trim().split('\n').slice(1).join(' | ')}`,
    `0   390px drawn: Test 390 |   960px drawn: Test 960 |   1280px ${NOT_DRAWN}: Test 390, Test 960`);
  t('cli render: a width that is not whole pixels exits 2', run('render', good, '--widths', 'wide').status, 2);
  t('cli render: a missing asset exits 4', run('render', broken).status, 4);
  const blank = canvasAt('rx');
  put(join(blank, 'project/test-390.dc.html'), '<!doctype html><body></body>');
  // A binding outside a <template> is fetched as its literal before the runtime fills it in: that
  // 404 is not a missing file, so the board still renders.
  const bound = canvasAt('rt');
  put(join(bound, 'project/test-390.dc.html'), '<!doctype html><main style="height:600px;background:#234">Board <img src="{{logo}}" alt=""></main>');
  t('render: an unfilled binding does not fail the board', await render(bound, { chromium }).then(() => 'rendered', (e) => e.message), 'rendered');
  t('render: a blank board fails', await render(blank, { chromium }).then(() => 'no error', (e) => e.message.includes('painted nothing')), true);

  // A v3 canvas: keyed boards sized w/h, the runtime saved as support.js, an image the board's script
  // sets from a /_blob/ id, and a binding the runtime fills in (in a <template>, as nothing fetches it).
  const sr = join(T, 'v3r');
  const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="red"/></svg>';
  put(join(sr, 'project/canvas.json'), JSON.stringify({ version: 3, boards: {
    'Home.dc.html': { x: 0, y: 0, w: 1440, h: 900, title: 'Home' }, 'Phone.dc.html': { x: 1500, y: 0, w: 390, h: 844 } } }));
  for (const f of ['Home', 'Phone']) {
    put(join(sr, `project/${f}.dc.html`), `<!doctype html><script src="./support.js"></script><template><img src="{{janeSrc}}"></template>
<main style="height:600px;background:#234;color:#fff">${f}</main><script>const items = [{ src: '/_blob/${B1}' }];
for (const it of items) { const i = document.createElement('img'); i.src = it.src; document.querySelector('main').append(i); }</script>`);
  }
  put(join(sr, 'artifact-type/dc-runtime.js'), 'window.dc = { runtime: true };');
  put(join(sr, `assets/${B1}`), SVG);
  const rr = repo('v3r-repo');
  const v3dir = join(rr, save(sr, { root: rr, dir: DIR, tickets: [{ key: 'PM-3', boards: [] }], epic: 'PM-2', url: URL1, version: '1' }).path);
  const v3out = await render(v3dir, { chromium, now: '2026-10-24T10:00:00Z' }).then((s) => s, (e) => e);
  t('v3 render: a PNG for every board at its own width', v3out.images?.map((s) => s.file).join(' ') ?? v3out.message, 'screens/home@1440.png screens/phone@390.png');
  for (const { name, at } of cssSaved) {
    t(`DS-2070 AC1 render (${name}): a stylesheet asset that loads a font asset renders with no missing file`, await render(at, { chromium }).then((s) => s.images.map((i) => i.file).join(' '), (e) => e.message), 'screens/kit@390.png');
  }
  // From file://, with nothing but the saved folder: every request stays on disk and succeeds.
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const off = [];
  page.on('request', (r) => { if (!r.url().startsWith('file:')) off.push(r.url()); });
  page.on('requestfailed', (r) => off.push(`${r.url()} failed`));
  await page.goto(pathToFileURL(join(v3dir, 'project/Home.dc.html')).href, { waitUntil: 'load' });
  const shown = await page.evaluate(() => [window.dc?.runtime === true, [...document.images].every((i) => i.complete && i.naturalWidth > 0)].join(' '));
  await browser.close();
  t('v3 file://: support.js and the asset load from disk', shown, 'true true');
  t('v3 file://: no request leaves the folder', off.join(' '), '');

  // A saved /_blob/ stylesheet has no extension: served for a <link rel=stylesheet>, it applies.
  const cs = join(T, 'blob-css');
  put(join(cs, 'project/b.html'), `<!doctype html><link rel="stylesheet" href="../assets/${B1}"><main>x</main>`);
  put(join(cs, `assets/${B1}`), 'main { background: rgb(1, 2, 3); }');
  const { server: csServer, origin: csOrigin } = await serve(cs);
  const csBrowser = await chromium.launch();
  const csPage = await csBrowser.newPage();
  await csPage.goto(`${csOrigin}project/b.html`, { waitUntil: 'networkidle' });
  const bg = await csPage.evaluate(() => getComputedStyle(document.querySelector('main')).backgroundColor);
  await csBrowser.close();
  csServer.close();
  t('render: an extensionless stylesheet asset applies', bg, 'rgb(1, 2, 3)');

  // DS-382 AC2: a board that still asks claude.ai for a file fails the render, and the request is
  // refused before it leaves the machine.
  const home = canvasAt('rh');
  put(join(home, 'project/test-390.dc.html'), '<!doctype html><main style="height:600px">Board<img src="https://claude.ai/_blob/0123456789abcdef0123456789abcdef"></main>');
  const homeErr = await render(home, { chromium }).then(() => 'no error', (e) => `${e.code}:${e.message}`);
  t('DS-382 AC2 render: a request to claude.ai fails it', homeErr.startsWith('4:not rendered: board "Test 390"') && homeErr.includes('https://claude.ai/_blob/') && homeErr.includes("design tool's host"), true);

  // DS-382 AC4/AC5: a built Storybook (index.json and an iframe that renders the story named in its
  // query) beside the canvas: the matched board is shot at each width beside its story, the other
  // board is listed as not compared.
  const sb = join(T, 'storybook-static');
  put(join(sb, 'index.json'), JSON.stringify({ v: 5, entries: {
    'pages-test-390--default': { id: 'pages-test-390--default', title: 'Pages/Test 390', name: 'Default', type: 'story' },
    'pages-broken--default': { id: 'pages-broken--default', title: 'Pages/Broken', name: 'Default', type: 'story' } } }));
  put(join(sb, 'iframe.html'), `<!doctype html><body><div id="storybook-root"></div><script>
const id = new URLSearchParams(location.search).get('id');
if (id.includes('broken')) document.body.className = 'sb-show-errordisplay';
else document.getElementById('storybook-root').innerHTML = '<main style="height:300px;background:#234;color:#fff">' + id + '</main>';
</script></body>`);
  const shots = join(T, 'shots');
  const cmp = await compare(good, { chromium, storybook: sb, out: shots, widths: [390, 768] }).then((r) => r, (e) => e);
  t('DS-382 AC4 compare: the board is paired with its story', cmp.pairs?.map((p) => `${p.board}=${p.story.id}`).join(' ') ?? cmp.message, 'Test 390=pages-test-390--default');
  t('DS-382 AC4 compare: a canvas and a built image at each width', ['canvas-test-390-390.png', 'built-test-390-390.png', 'canvas-test-390-768.png', 'built-test-390-768.png']
    .every((f) => readFileSync(join(shots, f)).subarray(1, 4).toString() === 'PNG'), true);
  t('DS-382 AC4 compare: the canvas image is at the width', readFileSync(join(shots, 'canvas-test-390-768.png')).readUInt32BE(16), 768);
  t('DS-382 AC5 compare: the board with no story is listed, not shot', `${cmp.unmatched?.join(' ')} ${existsSync(join(shots, 'canvas-test-960-390.png'))}`, 'Test 960 false');
  // Config §5 Breakpoints no longer adds widths: only the board's own and --widths.
  put(join(T, 'bp-768.md'), '## 5. Conventions\n| Field | Value |\n|---|---|\n| Breakpoints | `768` |\n');
  const cliC = spawnSync('node', [BIN, 'compare', good, '--storybook', sb, '--out', join(T, 'shots-cli'), '--widths', '1024'], { env: { ...process.env, DESK_CONFIG: join(T, 'bp-768.md') }, encoding: 'utf8' });
  t('DS-382 AC5 cli compare: exit 0 with a board not compared', cliC.status === 0 && cliC.stdout.includes('not compared: Test 960') && cliC.stdout.includes('compared: 1 of 2 boards'), true);
  t('AC4 cli compare: shoots at the board\'s own width and --widths, not config §5 Breakpoints', ['390', '768', '1024'].map((w) => existsSync(join(T, `shots-cli/built-test-390-${w}.png`))).join(' '), 'true false true');
  t('AC4 cli compare: a width asked for is labelled not drawn', cliC.stdout.includes(`  1024px (${NOT_DRAWN}): canvas-test-390-1024.png`), true);
  put(join(sb, 'index.json'), JSON.stringify({ v: 5, entries: { 'pages-test-390--default': { id: 'pages-broken--test-390', title: 'Pages/Test 390', name: 'Default', type: 'story' } } }));
  const errC = await compare(good, { chromium, storybook: sb, out: join(T, 'shots-err'), widths: [390] }).then(() => 'no error', (e) => `${e.code}:${e.message}`);
  t('DS-382 compare: a story on the error screen fails with exit 4, writing nothing', `${errC.startsWith('4:not compared: story pages-broken--test-390')} ${existsSync(join(T, 'shots-err'))}`, 'true false');
  t('DS-382 compare: no Storybook index exits 3', spawnSync('node', [BIN, 'compare', good, '--storybook', join(T, 'nothing'), '--out', join(T, 'x')], { encoding: 'utf8' }).status, 3);

  // DS-1478 AC2/AC3: four boards for one story, one per width: all four are compared, each at its
  // own width, against the story at that width.
  const pw4 = join(T, 'rpw');
  put(join(pw4, 'project/canvas.json'), JSON.stringify({ boards: [390, 768, 1024, 1440].map((w) => ({ title: `Hero ${w}`, width: w, file: `hero-${w}.dc.html` })) }));
  for (const w of [390, 768, 1024, 1440]) put(join(pw4, `project/hero-${w}.dc.html`), `<!doctype html><main style="height:300px;background:#234;color:#fff">Hero ${w}</main>`);
  const pw4r = repo('rpw-repo');
  const pw4dir = join(pw4r, save(pw4, { root: pw4r, dir: DIR, tickets: [{ key: 'DS-53', boards: [] }], url: URL1, version: '1' }).path);
  put(join(sb, 'index.json'), JSON.stringify({ v: 5, entries: { 'pages-hero--default': { id: 'pages-hero--default', title: 'Pages/Hero', name: 'Default', type: 'story' } } }));
  const cmp4 = await compare(pw4dir, { chromium, storybook: sb, out: join(T, 'shots-pw'), widths: [] }).then((r) => r, (e) => e);
  t('DS-1478 AC3 compare: four per-width boards, four compared', `${cmp4.pairs?.length ?? cmp4.message} ${cmp4.unmatched?.length}`, '4 0');
  t('DS-1478 AC2 compare: each board beside the story at its own width', cmp4.pairs?.map((p) => `${p.story.id}:${p.shots.map((s) => `${s.width}${s.drawn ? 'd' : ''}`).join(',')}`).join(' '),
    'pages-hero--default:390d pages-hero--default:768d pages-hero--default:1024d pages-hero--default:1440d');
  t('DS-1478 AC2 compare: the canvas image is shot at that width', readFileSync(join(T, 'shots-pw/canvas-hero-1440-1440.png')).readUInt32BE(16), 1440);
  const cliPw = spawnSync('node', [BIN, 'compare', pw4dir, '--storybook', sb, '--out', join(T, 'shots-pw-cli')], { env: { ...process.env, DESK_CONFIG: join(T, 'bp-390.md') }, encoding: 'utf8' });
  t('DS-1478 AC3 cli compare: reports four of four boards compared', cliPw.stdout.includes('compared: 4 of 4 boards'), true);

  // AC2/AC3: the saved deck's index.html opened from file://, with the network refused.
  const deckBrowser = await chromium.launch();
  try {
    const page = await deckBrowser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.route((u) => u.protocol !== 'file:', (r) => r.abort());
    await page.goto(pathToFileURL(join(dd, 'index.html')).href, { waitUntil: 'load' });
    const seen = await page.evaluate(() => [...document.querySelectorAll('.frame')].map((f) => {
      const r = f.getBoundingClientRect();
      const imgs = [...f.querySelectorAll('img')];
      return {
        id: f.querySelector('section')?.id, ratio: Math.round((r.width / r.height) * 1000) / 1000,
        notes: [...f.querySelectorAll('aside')].map((a) => getComputedStyle(a).display).join(','),
        images: imgs.every((i) => i.complete && i.naturalWidth > 0), crops: imgs.map((i) => getComputedStyle(i).objectPosition).join(','),
      };
    }));
    t('AC2 deck in a browser: every slide in order', seen.map((s) => s.id).join(','), 'short,who,gaps');
    t('AC2 deck in a browser: each slide at 16:9', seen.every((s) => s.ratio === Math.round((16 / 9) * 1000) / 1000), true);
    t('AC2 deck in a browser: speaker notes hidden', seen[0].notes, 'none');
    t('AC2 deck in a browser: images load from file://', seen.every((s) => s.images), true);
    t('AC3 deck in a browser: the data-crop focal point', seen[2].crops, '50% 0%,30% 70%');
  } finally {
    await deckBrowser.close();
  }
}

// attach puts a ticket's board screens on its Jira ticket, replacing an earlier attach's, against the
// attachments a recorded Jira issue read returns (tests/fixtures/jira-attachments.json).
{
  const ISSUE = read(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'jira-attachments.json'));
  const ad = join(T, 'attach-saved');
  const images = [['Admin 390', 'admin-390', 390], ['Admin 390', 'admin-390', 1280], ['Admin 1280', 'admin-1280', 390], ['Admin 1280', 'admin-1280', 1280]]
    .map(([board, screen, width]) => ({ board, screen, width, file: `screens/${screen}@${width}.png`, drawn: screen === `admin-${width}` }));
  for (const s of images) put(join(ad, s.file), `PNG ${s.screen} ${s.width}`);
  // A saved design and what render wrote beside it in screens/screens.json.
  const rendered = (dir, tickets, imgs, version = '7') => {
    put(join(dir, 'source.json'), JSON.stringify({ url: URL1, version: '7', tickets, boards: [] }));
    put(join(dir, 'screens/screens.json'), JSON.stringify({ version, images: imgs }));
  };
  rendered(ad, [{ key: 'ABC-1', boards: ['Admin 390'] }, { key: 'ABC-2' }], images);
  const fake = () => {
    const calls = [];
    return { calls, jira: (args) => {
      calls.push(args[0] === 'attach' ? [...args.slice(0, 2), ...args.slice(2).map((f) => `${f.split('/').pop()}=${read(f)}`)] : args);
      return args[0] === 'get' ? ISSUE : '';
    } };
  };
  const f1 = fake();
  const r1 = attachScreens(ad, { key: 'ABC-1', perm: 'yes', jira: f1.jira });
  t('AC1 attach: each of the ticket\'s boards goes on the ticket as one screen at the width it was drawn for, named by its folder and board', f1.calls.find((c) => c[0] === 'attach')?.join(' '),
    'attach ABC-1 design-attach-saved@admin-390@390.png=PNG admin-390 390');
  t('AC2 attach: an earlier attach\'s screens are deleted once the new ones are on; another folder\'s screens and a file someone else attached are kept', f1.calls.slice(1).map((c) => c.join(' ')).join(' | '),
    'attach ABC-1 design-attach-saved@admin-390@390.png=PNG admin-390 390 | rest DELETE api/3/attachment/10037 | rest DELETE api/3/attachment/10038');
  t('AC2 attach: says what it replaced', `${r1.state} ${r1.replaced.join(',')}`, 'attached design-attach-saved@admin-390@390.png,design-attach-saved@old-board@768.png');
  {
    const bad = join(T, 'attach-escape');
    put(join(bad, 'secret.png'), 'not a screen');
    rendered(bad, [{ key: 'ABC-1' }], [{ board: 'B', screen: 'b', width: 390, file: 'screens/../secret.png' }]);
    const f = fake();
    t('attach: a recorded screen outside screens/ is refused before anything is sent', `${throws(() => attachScreens(bad, { key: 'ABC-1', perm: 'yes', jira: f.jira })).startsWith('2:not a rendered screen of')} ${f.calls.length}`, 'true 0');
    mkdirSync(join(bad, 'screens'), { recursive: true });
    symlinkSync(join(bad, 'secret.png'), join(bad, 'screens', 'b@390.png'));
    rendered(bad, [{ key: 'ABC-1' }], [{ board: 'B', screen: 'b', width: 390, file: 'screens/b@390.png' }]);
    t('attach: a screen that is a symlink is refused before anything is sent', `${throws(() => attachScreens(bad, { key: 'ABC-1', perm: 'yes', jira: f.jira })).startsWith('2:not a rendered screen of')} ${f.calls.length}`, 'true 0');
  }
  t('AC1 attach: a ticket naming no boards attaches one screen of every board', (() => { const f = fake(); attachScreens(ad, { key: 'ABC-2', perm: 'yes', jira: f.jira }); return f.calls.find((c) => c[0] === 'attach').slice(2).map((x) => x.split('=')[0]).join(' '); })(),
    'design-attach-saved@admin-390@390.png design-attach-saved@admin-1280@1280.png');
  {
    const wide = join(T, 'attach-undrawn');
    const imgs = [390, 1280].map((width) => ({ board: 'Home', screen: 'home', width, file: `screens/home@${width}.png`, drawn: false }));
    for (const s of imgs) put(join(wide, s.file), `PNG ${s.width}`);
    rendered(wide, [{ key: 'ABC-1' }], imgs);
    const f = fake();
    attachScreens(wide, { key: 'ABC-1', perm: 'yes', jira: f.jira });
    t('AC1 attach: a board with no drawn width recorded goes on as its widest screen', f.calls.find((c) => c[0] === 'attach').slice(2).join(' '), 'design-attach-undrawn@home@1280.png=PNG 1280');
  }
  {
    // Two boards named "Home", drawn at 390 and at 1280: render slugs them home and home-2, and the
    // ticket names both by their shared name, so each goes on at its own drawn width.
    const twin = join(T, 'attach-twin');
    const imgs = [['home', 390], ['home', 390, 1280], ['home-2', 1280], ['home-2', 1280, 390]]
      .map(([screen, drawnAt, width = drawnAt]) => ({ board: 'Home', screen, width, file: `screens/${screen}@${width}.png`, drawn: width === drawnAt }));
    for (const s of imgs) put(join(twin, s.file), `PNG ${s.screen} ${s.width}`);
    rendered(twin, [{ key: 'ABC-1', boards: ['Home'] }], imgs);
    const f = fake();
    attachScreens(twin, { key: 'ABC-1', perm: 'yes', jira: f.jira });
    t('AC1 attach: two boards sharing a name each go on, at the width each was drawn for', f.calls.find((c) => c[0] === 'attach').slice(2).map((x) => x.split('=')[0]).join(' '),
      'design-attach-twin@home@390.png design-attach-twin@home-2@1280.png');
  }
  for (const perm of ['ask', 'no']) {
    const f = fake();
    t(`AC4 attach: config §3 jira-edit ${perm} attaches nothing and reads nothing from Jira`, `${attachScreens(ad, { key: 'ABC-1', perm, jira: f.jira }).state} ${f.calls.length}`, 'refused 0');
  }
  {
    const old = join(T, 'attach-old-render');
    put(join(old, 'screens/a@390.png'), 'PNG');
    rendered(old, [{ key: 'ABC-1' }], [{ board: 'A', screen: 'a', width: 390, file: 'screens/a@390.png', drawn: true }], '6');
    t('attach: screens rendered from another version attach nothing', attachScreens(old, { key: 'ABC-1', perm: 'yes', jira: fake().jira }).state, 'none');
  }
  t('attach: a ticket not on the saved design is refused', throws(() => attachScreens(ad, { key: 'ABC-9', perm: 'yes', jira: fake().jira })).startsWith('2:ABC-9 is not a ticket of this saved design'), true);
  const unrendered = join(T, 'attach-unrendered'); put(join(unrendered, 'source.json'), JSON.stringify({ url: URL1, version: '7', tickets: [{ key: 'ABC-1' }], boards: [] }));
  t('attach: nothing rendered attaches nothing', attachScreens(unrendered, { key: 'ABC-1', perm: 'yes', jira: fake().jira }).state, 'none');

  // The command line, against a desk-jira that logs what it is asked and answers with the recording.
  const bin = join(T, 'fake-jira-bin'); const log = join(T, 'fake-jira.log');
  put(join(bin, 'desk-jira'), `#!/bin/sh\necho "$*" >> "${log}"\ncase "$1" in get) cat "${join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'jira-attachments.json')}" ;; attach) shift 2; for f in "$@"; do [ -f "$f" ] || exit 9; done ;; esac\n`);
  execFileSync('chmod', ['+x', join(bin, 'desk-jira')]);
  const permCfg = (v) => { const f = join(T, `attach-${v}.md`); put(f, `## 3. Permissions\n\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n| \`jira-edit\` | Edit tickets | \`yes\` | \`${v}\` |\n`); return f; };
  const attachCli = (v) => spawnSync('node', [BIN, 'attach', ad, '--key', 'ABC-1'], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, DESK_CONFIG: permCfg(v) }, encoding: 'utf8' });
  const yes = attachCli('yes');
  t('AC1 cli attach: exit 0, naming each screen attached and each one replaced', `${yes.status} ${yes.stdout.trim().split('\n').join(' | ')}`,
    '0 attached: design-attach-saved@admin-390@390.png to ABC-1 | replaced: design-attach-saved@admin-390@390.png | replaced: design-attach-saved@old-board@768.png');
  t('AC1 cli attach: the staged files existed when desk-jira sent them', read(log).trim().split('\n').length, 4);
  const no = attachCli('ask');
  t('AC4 cli attach: jira-edit ask attaches nothing and says why', `${no.status} ${no.stdout.startsWith('not attached: config §3 jira-edit is "ask", so no screens go on ABC-1')}`, '0 true');
  t('AC4 cli attach: desk-jira is not called', read(log).trim().split('\n').length, 4);
  const noCfg = spawnSync('node', [BIN, 'attach', ad, '--key', 'ABC-1'], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, DESK_CONFIG: join(T, 'attach-no-such-config.md') }, encoding: 'utf8' });
  t('AC4 cli attach: with no config it attaches nothing and says the config is missing', `${noCfg.status} ${noCfg.stdout.startsWith('not attached: there is no desk config for this repo')} ${read(log).trim().split('\n').length}`, '0 true 4');
}

// save says when the artifact is not shared with the organisation, from the sharing the skill read.
{
  t('AC3 sharing: not shared names how to share it', sharingLine('no', URL1), `unshared: ${URL1} is not shared with your organisation, so another developer cannot open it: open it on claude.ai, choose Share, and give your organisation access`);
  t('AC3 sharing: unknown asks for a check', sharingLine('unknown', URL1).startsWith(`check: could not tell whether ${URL1} is shared with your organisation`), true);
  t('AC3 sharing: shared says nothing', sharingLine('yes', URL1), null);
  const r = repo('r-shared');
  const shCli = (...a) => spawnSync('node', [BIN, 'save', s1, '--key', 'DS-80', '--url', URL1, '--version', '7', ...a], { cwd: r, env, encoding: 'utf8' });
  const unshared = shCli('--shared', 'no');
  t('AC3 cli save --shared no: saves, then names how to share it', `${unshared.status} ${unshared.stdout.includes(`\nunshared: ${URL1} is not shared`)}`, '0 true');
  t('AC3 cli save --shared yes: no sharing line', /^(unshared|check):/m.test(shCli('--shared', 'yes').stdout), false);
  t('cli save --shared: any other value is a usage error', shCli('--shared', 'maybe').status, 2);
}

// An admit refused on a value a linked design frame shows is read by the session's design connector
// and written into the ticket, then admitted again; only a frame no connector reads goes to the person.
{
  const admit = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'skills', 'desk-admit', 'SKILL.md'), 'utf8');
  const step2 = admit.slice(admit.indexOf('## 2. Refused'), admit.indexOf('| `<why>` says |'));
  t('desk-admit §2 reads a linked design frame through the design connector before asking, and writes it into the ticket', ['get_design_context', 'the Artifact tool', "ticket's Design section", 'run step 1 again', 'only when no connector'].every((x) => step2.includes(x)), true);
}

rmSync(T, { recursive: true, force: true });
if (fails) { console.log(`FAIL ${fails} check(s)`); process.exit(1); }
