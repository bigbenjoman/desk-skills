#!/usr/bin/env node
// Compares the desk app with the approved Dispatch boards, offline: 41 boards at 3 sizes in 2 themes, 246 cases, each
// against its own render. The renders stay off GitHub, so this runs on the Mac that holds them, never in CI.
//   node tests/compare_approved_boards.mjs <approved-v3> [--catalogue <catalogue-v4>] [--out <dir>] [--board <id>]
//       builds desk/ui into a throwaway home, draws every board from made-up data (approved-data.mjs) and prints a
//       line for each case: the share of its pixels that differ and the box they are in. A difference is reported,
//       never a failure: the boards are a prototype over other data. The catalogue is compared with catalogue-v4's 15
//       renders instead of its approved-v3 board, which was never drawn at 1440. --out keeps each pair as
//       canvas-<board>-<width>-<theme>.png and after-…, which desk/bin/stitch-boards.mjs reads, beside report.json.
//       Exit 0 when every case is accounted for; 3 when some are held, since no reference for them was given or the
//       board could not be drawn; 2 on a usage error or a reference that is not the approved one; 6 with no Playwright.
//       report.json says `verified` only on exit 0 of a full run, and is removed before a run starts, so one that stops
//       part way leaves nothing that reads as verified.
import { copyFileSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPlaywright, importPlaywright } from '../desk/bin/find-playwright.mjs';
import { pngSize } from '../desk/bin/stitch-boards.mjs';
import { boardOf, BOARDS, caseName, CASES, openCatalogue, openReference, SIZES, THEMES } from './approved-boards.mjs';
import { makeDiffer, openBoard, serveApp, shoot, throwaway } from './approved-run.mjs';

const CATALOGUE = 'catalogue';
// Every case as { board, width, theme, reference } or, with nothing to compare it with, { …, held } or { …, none }.
// The catalogue's views each stand in the report under a name of their own.
export function plan(renders, catalogue) {
  const cases = CASES.filter((c) => c.board !== CATALOGUE).map((c) => ({ ...c, reference: renders.get(`${c.board}-${c.width}-${c.theme}`) }));
  const v4 = (catalogue ?? []).map(({ view, width, theme, path }) => ({ board: view === 'ranked' ? CATALOGUE : `${CATALOGUE}-${view}`, view, width, theme, reference: path }));
  const left = CASES.filter((c) => c.board === CATALOGUE && !v4.some((x) => x.board === CATALOGUE && x.width === c.width && x.theme === c.theme))
    .map((c) => ({ ...c, view: 'ranked', ...(c.width === 1440 ? { none: 'catalogue-v4 has no render at 1440' } : { held: 'no catalogue-v4 reference was given' }) }));
  return [...cases, ...v4, ...left];
}

const share = (n) => (n === 0 ? 'no difference' : n < 0.0005 ? 'under 0.1% differs' : `${(100 * n).toFixed(1)}% differs`);
export const lineOf = (c) => `${caseName(c)}: ${c.held ? `held, ${c.held}` : c.none ? `not compared, ${c.none}` : `${share(c.share)}${c.box ? ` within ${c.box[2]}x${c.box[3]} at ${c.box[0]},${c.box[1]}` : ''}${c.size ? `, reference ${c.size.join('x')}` : ''}`}`;

// Draws and compares each of `cases` against the build in `dist`, calling `each` as one is done.
async function compare(cases, { browser, dist, out = null, each = () => {} }) {
  const server = await serveApp(dist), differ = await makeDiffer(browser);
  const done = [];
  const finish = (c) => { done.push(c); each(c); };
  try {
    cases.filter((c) => !c.reference).forEach(finish);
    for (const id of new Set(cases.filter((c) => c.reference).map((c) => c.board))) {
      const own = cases.filter((c) => c.board === id && c.reference);
      const board = own[0].view ? { ...boardOf(own[0].view), id } : BOARDS.find((b) => b.id === id);
      const undrawn = (c, e) => finish({ ...c, held: `it could not be drawn: ${e.message.split('\n')[0]}` });
      let shown;
      try { shown = await openBoard(browser, server, board); } catch (e) { own.forEach((c) => undrawn(c, e)); continue; }
      for (const c of own) {
        const want = readFileSync(c.reference), px = pngSize(want, c.reference);
        // Drawn at the reference's own height, which catalogue-v4 does not share with the boards.
        try { await shown.set({ width: c.width, height: Math.round(px.height / (px.width / c.width)), theme: c.theme }); } catch (e) { undrawn(c, e); continue; }
        const got = await shoot(shown.page);
        if (out) {
          const name = `${c.board}-${c.width}-${c.theme}.png`;
          copyFileSync(c.reference, join(out, `canvas-${name}`));
          writeFileSync(join(out, `after-${name}`), got);
        }
        finish({ ...c, ...await differ.diff(want, got, c.width) });
      }
      await shown.close();
    }
  } finally { await differ.close(); server.close(); }
  return done;
}

// `compare` in LANES at once, each with a server of its own and a share of the boards: the same cases, sooner.
const LANES = 4;
export async function compareAll(cases, options) {
  const boards = [...new Set(cases.map((c) => c.board))];
  const parts = Array.from({ length: LANES }, (_, i) => cases.filter((c) => boards.indexOf(c.board) % LANES === i));
  return (await Promise.all(parts.map((part) => compare(part, options)))).flat();
}

// What a run of `done` comes to. One board of the 41 (`only`) never verifies them all.
export function outcome(done, only = false) {
  const held = done.filter((c) => c.held).length, compared = done.filter((c) => c.share != null).length;
  return { held, compared, verified: !held && !only, status: held ? 3 : 0 };
}

function args(argv) {
  const o = { dir: null };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = /^--(catalogue|out|board)$/.exec(argv[i])?.[1];
    if (flag) { i += 1; if (!argv[i]) return null; o[flag] = argv[i]; } else if (argv[i].startsWith('--') || o.dir) return null; else o.dir = argv[i];
  }
  return o.dir && (!o.board || BOARDS.some((b) => b.id === o.board)) ? o : null;
}

async function main(argv) {
  const o = args(argv);
  if (!o) { console.error('usage: compare_approved_boards.mjs <approved-v3> [--catalogue <catalogue-v4>] [--out <dir>] [--board <id>]'); return 2; }
  const report = o.out && join(o.out, 'report.json');
  if (o.out) { mkdirSync(o.out, { recursive: true }); rmSync(report, { force: true }); }
  let cases;
  try { cases = plan(openReference(resolve(o.dir)), o.catalogue && openCatalogue(resolve(o.catalogue))); } catch (e) {
    if (e.code !== 'reference') throw e;
    console.error(`refused: ${e.message}. Nothing was compared.`);
    return 2;
  }
  if (o.board) cases = cases.filter((c) => c.board === o.board || (c.view && o.board === CATALOGUE));
  const pw = findPlaywright();
  if (!pw.entry) { console.error(`no desk Playwright (tried ${pw.tried.join(', ')}): run install.sh`); return 6; }
  const app = throwaway();
  app.install();
  const { chromium } = await importPlaywright(pw);
  const browser = await chromium.launch();
  let done;
  try { done = await compareAll(cases, { browser, dist: app.dist, out: o.out, each: (c) => console.log(lineOf(c)) }); } finally { await browser.close(); }
  const { held, compared, verified, status } = outcome(done, !!o.board);
  if (report) writeFileSync(report, `${JSON.stringify({ verified, boards: BOARDS.length, sizes: SIZES.length, themes: THEMES.length, cases: done.map(({ reference, view, ...c }) => c) }, null, 1)}\n`);
  console.log(`\n${done.length} cases: ${compared} compared, ${done.length - compared - held} with no render to compare, ${held} held${verified ? '' : '. Not verified'}`);
  return status;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) process.exit(await main(process.argv.slice(2)));
