#!/usr/bin/env node
// Saves a Claude Design canvas into the repo, so it renders offline and every worktree, autopilot
// worker and design agent reads the same files, whichever account made the artifact. The Artifact
// tool reads the published files (desk-design never talks to claude.ai); this copies them into
// config §2 "Design canvases directory" (default docs/design/) and records where they came from.
//   node desk-design.mjs write  <dir> --url <u> --version <v> --key <K> [--boards <a,b>] [--key ...]
//                               [--epic <E>] [--fetched-at <iso>]
//       writes source.json and README.md into <dir> (a snapshot, or a saved canvas)
//   node desk-design.mjs save   <src> --key <K> [--epic <E>] [--url <u> --version <v>] [--boards <a,b>]
//                               [--shared yes|no|unknown]
//       copies canvas.json, every board's HTML and the local files they reference (support.js,
//       fonts, CSS, images, and each /_blob/<id> asset as assets/<id><ext>, which the boards are
//       pointed at), and every other file in <src>, from <src> into <design dir>/<EPIC or KEY>/ of
//       the current checkout, or into the folder that already holds the same artifact, then writes
//       source.json and README. It saves no rendered screenshot (render draws them on demand): a
//       png, jpg or webp a source.json lists as rendered, or one under screens/, png/ or
//       screenshots/ that no text file names, is left out and printed as dropped:, and what an
//       earlier render wrote into the folder's screens/ is removed. A
//       support.js the snapshot lacks is copied from its dc-runtime.js, which the artifact serves
//       in its place. A Slides deck (deck.json and slides/<id>.html) is saved the same way, with an
//       index.html beside it that shows every slide in order offline. source.json records the
//       kind: canvas, deck or page. The design directory goes into the clone's info/exclude, so
//       nothing saved (its fonts and images included) is picked up by a commit. --shared is
//       whether the artifact is shared with the user's organisation: `no` prints an unshared: line
//       naming how to share it, `unknown` a check: line
//   node desk-design.mjs import <file> --url <u> --key <K> [--boards <a,b>] [--key ...] [--epic <E>]
//       takes a design's self-contained HTML export as a single-page snapshot under
//       <state>/designs/<EPIC or KEY>/ (or the folder already holding the artifact): source.json
//       records from: export, the file's name and sha256, and its modified time as the version. Exit 4,
//       recording nothing, when the page loads a file from anything but a data: or blob: URL
//   node desk-design.mjs propose ...
//       retired: exits 2 pointing at save, then publish (designs live on design refs, never a branch)
//   node desk-design.mjs publish <snapshot dir | saved dir> [--force]
//       pushes the design, as save builds it (renders left off by the keep rule, each printed as
//       dropped:), to refs/desk/designs/<EPIC or KEY> on origin: one commit per save, its parent the
//       version before. No branch, no PR, nothing when the ref already holds it; exit 3, pushing
//       nothing, when the ref holds a newer version (--force pushes this one over it). In a public
//       repo it pushes nothing and the design stays in <state>/designs/<FOLDER>, copied there if it
//       was not. Exit 3, the design kept there too, when the push is refused, origin cannot be
//       reached or the repo's visibility cannot be read
//   node desk-design.mjs fetch [<FOLDER> ...]
//       unpacks each published design (every one without a folder) into <design dir>/<FOLDER>/ of
//       this checkout, which git ignores, leaving one already at the ref's newest version (and its
//       render) as it is; exit 3 when origin cannot be reached
//   node desk-design.mjs migrate
//       moves the design folders the repo's branches track onto design refs, then opens a PR per
//       branch deleting those confirmed on origin (design-migrate.mjs says how), and puts each design's
//       hand-off (its Claude Design link, and its boards' screens) on every unfinished Jira ticket it
//       serves (design-backfill.mjs); exit 3, changing nothing, when the repo's visibility cannot be
//       read or origin cannot be reached
//   node desk-design.mjs migrate --all
//       migrates every repo desk is configured for on this machine, each in its own repo root with its
//       own config, then prints one summary line per repo; exit 6, touching no repo, when no browser
//       can render, and 3 when any repo was not migrated (design-migrate.mjs says how)
//   node desk-design.mjs status <saved dir | artifact URL> --version <v>
//       exit 0 when the saved copy is that version, 3 when the artifact has moved on
//   node desk-design.mjs check  <KEY | ticket file> [--key <K>]
//       exit 1 when the ticket's Design section links a Claude Design artifact, or the rest of it
//       (Out of scope aside) a claude.ai artifact, with no copy saved on the batch's base
//       (origin/<base> where fetched), whatever the working tree holds, and no snapshot
//   node desk-design.mjs copies <KEY | ticket file> [--key <K>]
//       one `<url>\t<copy, or ->` line per claude.ai artifact the ticket links: the folder saved in
//       this checkout or on the base, else its snapshot; what a worker reads instead of the link.
//       Exit 1 when any has no copy
//   node desk-design.mjs snapshots <KEY | ticket file> [--key <K>]
//       one `<url>\t<snapshot folder, or ->\t<saved folder, or ->` line per Claude Design artifact the
//       Design section links: the snapshot found by URL in this state's designs/ and, in a named
//       batch, the repo state's; the folder it is saved under on the base or published to
//   node desk-design.mjs prepare <KEY | ticket file> [--key <K>]
//       readies a worker's worktree: unpacks each published design the ticket links and renders each
//       copy's boards at their drawn widths (under the browser lock). A copy the branch tracks that
//       differs from its design ref is overwritten with the ref in this worktree alone (unpackDesign's
//       shadow), printed as a `shadowed:` line and logged once in the repo state's design-refs.jsonl.
//       Exit 5, with a `park:` line, when a linked design has no copy anywhere or a copy does not render
//       (no browser, among others)
//   node desk-design.mjs unshadow
//       undoes prepare's shadow in this worktree (unshadowDesigns), before a merge, rebase or checkout
//       that git would otherwise refuse; a no-op where nothing is shadowed. Exit 3, with a `held:` line,
//       when a shadowed folder holds a file no version of the ref has (a save): that folder is untouched
//   node desk-design.mjs shadow <KEY | ticket file> [--key <K>]
//       puts the ref back once that merge, rebase or checkout is done: prepare, but rendering nothing
//       (a `not rendered:` line names each copy with no render of its version). Exit 5, with a
//       `missing:` line, when a linked design has no copy
//   node desk-design.mjs render <saved dir> [--widths <w,w>]
//       renders each board once, at the width it was drawn for, and at each --widths width (labelled
//       not drawn by the designer), into <dir>/screens/<board>@<width>.png with screens.json listing
//       them; screens/ ignores itself in git, and source.json and the README are left as saved. Exit
//       4 (nothing written) when a board fails to load a file, asks claude.ai for one, or renders
//       blank, 6 when there is no browser to render with (Playwright or its Chromium missing). In a
//       folder committed before designs moved to design refs, a binary file its desk-written .gitignore
//       lists and this checkout lacks is first copied back from the artifact's snapshot of that
//       version; exit 4 when none holds it. compare does the same
//   node desk-design.mjs attach <saved dir> --key <K>
//       attaches one screen per board of <K>'s, at the width it was drawn for, to the Jira ticket <K>
//       as design-<folder>@<board>@<width>.png, then deletes the ones an earlier attach of the same
//       folder left there; attaches nothing, saying why, when config §3 jira-edit is not yes (or there is no
//       config) or no screens are rendered
//   node desk-design.mjs compare <saved dir> --storybook <built folder> --out <dir> [--boards <a,b>]
//                                [--widths <w,w>]
//       shoots each board beside the story whose id or title matches its name, at the board's own
//       width and each --widths width (as render), into <out> as canvas-<board>-<w>.png and
//       built-<board>-<w>.png; a board whose name matches no story is looked up again without a
//       trailing width that is its own (`Hero 390` drawn at 390); a board with no story is listed as
//       not compared. Exit 3 when there
//       is no Storybook index there, 4 (nothing written) when a board or story fails, 6 as render
//   node desk-design.mjs estimate <saved dir> [--key <K>]
//       the uploads the ticket's PR needs once boards are stitched (its boards × config §5 Themes,
//       one when unset) and the time at the upload pace; a `flag:` line when that is over an hour
// `--boards` binds to the `--key` before it; a key with none uses every board. compare's
// `--boards` names the boards to shoot, every board without it. A board is named by its title, which
// may hold commas, or its file name; a name matching no board exits 2. Usage errors exit 2.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, normalize, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import * as E from './desk-env.mjs';
import { designDirOf } from './config-schema.mjs';
import { isEpic } from './desk-q-eta.mjs';
import { excludeFromGit } from './git-exclude.mjs';
import { parseCapture } from './stitch-boards.mjs';

export const safeId = (s) => E.SAFE_ID.test(String(s ?? '')) && !String(s).includes('..');
const fail = (msg, code = 2) => { const e = new Error(msg); e.code = code; throw e; };

// ---- the canvas ------------------------------------------------------------------------------

// The boards canvas.json names, as [{name, width, file}], in order. Its exact shape is the design
// tool's, so any object carrying a numeric `width` and a name-like field counts as a board, as does
// one sized by `w` that names its file. An object keyed by an HTML file name is that file's board,
// named by it when it has no title.
export function parseBoards(canvas) {
  const out = []; const seen = new Set();
  const walk = (v, key) => {
    if (Array.isArray(v)) { v.forEach((x) => walk(x)); return; }
    if (!v || typeof v !== 'object') return;
    const keyFile = typeof key === 'string' && /\.html?$/i.test(key) ? key : null;
    const name = v.title ?? v.name ?? v.label ?? v.id ?? keyFile?.replace(/(?:\.dc)?\.html?$/i, '');
    const width = typeof v.width === 'number' ? v.width : v.w;
    const file = [v.file, v.src, v.path, v.html].find((f) => typeof f === 'string') ?? keyFile;
    // A `w` alone is any canvas item's size (a note, a group); only one with a file is a board.
    if (typeof width === 'number' && typeof name === 'string' && name && (typeof v.width === 'number' || file)) {
      const id = `${name}\0${width}\0${file}`;
      if (!seen.has(id)) { seen.add(id); out.push({ name, width, file }); }
    }
    Object.entries(v).forEach(([k, x]) => walk(x, k));
  };
  walk(canvas);
  return out;
}

// Every reference a board or stylesheet makes: src/href attributes, CSS url() and @import. A
// template binding (`{{janeSrc}}`) is filled in at runtime, so it names no file. A `<dc-import>`
// picks its component by `name`, and its other attributes are that component's props, so a
// `src="LinkedIn"` on it is a value the board shows, not a file it loads.
const DC_IMPORT = /<dc-import\b(?:"[^"]*"|'[^']*'|[^>"'])*>/gi;
// The two forms a stylesheet names a file in: what comes before the reference, then the reference, quotes included.
const CSS_URL = /(url\(\s*)("[^"]*"|'[^']*'|[^)'"\s]+)(?=\s*\))/gi;
const CSS_IMPORT = /(@import\s+)("[^"]*"|'[^']*')/gi;
const unquote = (s) => s.replace(/^(["'])([\s\S]*)\1$/, '$2');
export function references(text) {
  const refs = [];
  const add = (r) => { if (r && !refs.includes(r)) refs.push(r); };
  const tags = text.replace(DC_IMPORT, '');
  for (const m of tags.matchAll(/\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) add(m[1] ?? m[2]);
  for (const m of tags.matchAll(/\b(?:image)?srcset\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) candidates(m[1] ?? m[2]).forEach(add);
  for (const re of [CSS_URL, CSS_IMPORT]) for (const m of text.matchAll(re)) add(unquote(m[2]));
  return refs.map((r) => r.trim()).filter((r) => r && !r.includes('{{'));
}

// An image in the artifact's asset store, `/_blob/<id>`, wherever a board names it: an attribute,
// CSS, or a string in its script. Saved as assets/<id><ext> beside canvas.json.
const BLOB_ID = '[0-9a-f]{32}';
const BLOB = new RegExp(`(?:https?://[^/\\s"'\`]+)?/_blob/(${BLOB_ID})\\b`, 'gi');
const isAssetId = (s) => new RegExp(`^${BLOB_ID}$`).test(s);
export const blobIds = (text) => [...new Set([...text.matchAll(BLOB)].map((m) => m[1].toLowerCase()))];

// The asset ids a text loads as stylesheets: by a stylesheet <link>, or by @import.
const LINK = /<link\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi;
const sheetIds = (text) => [
  ...(text.match(LINK) ?? []).filter((tag) => /\srel\s*=\s*(?:"[^"]*\bstylesheet\b|'[^']*\bstylesheet\b|stylesheet\b)/i.test(tag)),
  ...(text.match(/@import\s+(?:url\(\s*)?["']?[^"')\s;]+/gi) ?? []),
].flatMap(blobIds);

// The extension an asset file is saved under: its own, else what its first bytes say it is. `sheet` is
// whether something loads it as a stylesheet, which settles a text file whatever it opens with.
function assetExt(path, sheet = false) {
  if (extname(path)) return extname(path).toLowerCase();
  const b = readFileSync(path).subarray(0, 512);
  if (b[0] === 0x89 && b.subarray(1, 4).toString() === 'PNG') return '.png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return '.jpg';
  if (b.subarray(0, 4).toString() === 'GIF8') return '.gif';
  if (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return '.webp';
  // A font a board's @font-face loads from the asset store.
  const font = { wOF2: '.woff2', wOFF: '.woff', OTTO: '.otf', true: '.ttf', '\0\x01\0\0': '.ttf' }[b.subarray(0, 4).toString('latin1')];
  if (font) return font;
  if (sheet || isCss(readFileSync(path, 'utf8'))) return '.css';
  if (/<svg\b/i.test(b.toString('utf8'))) return '.svg';
  return '';
}

// Whether a text opens, past any comments, as a stylesheet does: for one a script loads, which no
// <link> or @import names. That is an at-rule, or a selector, `{`, and a declaration, nested rule or
// `}`. A script's opening is neither: it is no selector, or it starts with a word of the language
// (`const {a: b} = c`). Renamed .css, it would be served as a stylesheet and never run.
// Each escaped character (`.w-1\/2`) is read as `_`, and each string as an empty one, so neither ends
// a selector early. A name may hold any character past ASCII but U+FFFD, which is a byte that is no text.
const CSS_OPAQUE = /\/\*[\s\S]*?\*\/|\\[^\n]|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'/g;
const CSS_AT = /^@(?:charset|import|namespace|layer|font-face|font-feature-values|counter-style|page|media|supports|container|scope|property|(?:-webkit-)?keyframes)\b/i;
const SCRIPT_WORD = /^(?:const|let|var|do|try|finally|else|class|export|import|return|async|static|interface|type|enum|namespace|module|declare|abstract)(?![\w\x80-\ufffc-])/;
const CSS_RULE = /^(?:[\w\x80-\ufffc\s*.#>+~,|&%-]|::?[a-z-]+(?![\w-])(?:\((?:[^()]|\([^()]*\))*\))?|\[[^\]]*\])+\{\s*(?:[}@&.#:>+~*[]|(?:--|-?[a-z_\x80-\ufffc])[\w\x80-\ufffc-]*\s*:)/i;
const isCss = (text) => {
  const at = text.replace(CSS_OPAQUE, (m) => (m[0] === '/' ? '' : m[0] === '\\' ? '_' : m[0] + m[0])).trimStart();
  return CSS_AT.test(at) || (!SCRIPT_WORD.test(at) && CSS_RULE.test(at));
};

const isRemote = (r) => /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(r);
const isInline = (r) => /^(?:data|blob|about|javascript|mailto|tel):/i.test(r) || r.startsWith('#');
const TEXT = new Set(['.html', '.htm', '.css']);

// Every URL a script names that is a script, stylesheet or font it loads. A script names other URLs
// that load nothing (an XML namespace, an error page), so only those paths count.
export function scriptLoads(text) {
  const out = [];
  for (const [u] of text.matchAll(/https?:\/\/[^\s"'`\\()<>]+/gi)) {
    let path;
    try { path = new URL(u).pathname; } catch { continue; }
    if (/\.(?:m?js|css|woff2?|ttf|otf)$/i.test(path) && !out.includes(u)) out.push(u);
  }
  return out;
}

// The hosts a list of remote URLs loads from, in order, each once.
export const remoteHosts = (urls) => [...new Set(urls.map((u) => {
  try { return new URL(u.startsWith('//') ? `https:${u}` : u).host.toLowerCase(); } catch { return null; }
}).filter(Boolean))];

// The DC runtime a board loads as ./support.js: the artifact serves it at runtime rather than
// publishing it, so a snapshot carries it under the type's own name.
const RUNTIME = 'dc-runtime.js';

function walkFiles(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = join(dir, d.name);
    return d.isDirectory() ? walkFiles(p, base) : d.isFile() ? [relative(base, p)] : [];
  });
}

// What to copy out of a snapshot: canvas.json, every HTML file beside it, and every local file
// those reference, followed through CSS, a stylesheet asset's included. A Slides deck has deck.json in
// its place (`deck`), and each slide deck.json orders is slides/<id>.html beside it. A single-page
// artifact has neither (`canvas` and `deck` null): its pages are the HTML files beside the shallowest one. `kind` says
// which of the three it is. A reference that leaves <src> or names a file the
// snapshot lacks is `missing`; one to another host, or a file a saved script loads from one, is
// `remote` (it needs the network to render).
// `blobs` maps each asset id the boards and stylesheets use to its saved path, `sheets` holds the ids
// loaded as stylesheets, and `copyFrom` maps a saved path to the snapshot file it comes from where the two differ: an asset, or support.js from dc-runtime.js.
// `lacks` is the part of `missing` only the artifact serves, never among its published files: each
// support.js path with no dc-runtime.js beside it ({runtime}) and each asset id ({asset}), once
// apiece; `alsoMissing` is whether anything else is missing.
// Where a snapshot's files hold what the artifact serves rather than publishes: each asset, a file named
// by its id with or without an extension anywhere in it, and the runtime; the shortest path wins.
function artifactFiles(all) {
  const assetAt = new Map();
  for (const f of all) {
    const id = basename(f).replace(/\.[^.]*$/, '').toLowerCase();
    if (isAssetId(id) && (!assetAt.has(id) || f.length < assetAt.get(id).length)) assetAt.set(id, f);
  }
  const runtime = all.filter((f) => basename(f) === RUNTIME).sort((a, b) => a.length - b.length)[0];
  return { assetAt, runtime };
}

export function collect(src) {
  const all = walkFiles(src);
  const shallowest = (name) => all.filter(name).sort((a, b) => a.split(sep).length - b.split(sep).length || a.length - b.length)[0];
  const kind = kindOfFiles(all);
  if (!kind) fail(`no canvas.json, deck.json or page under ${src}: read the artifact's project/canvas.json, project/deck.json, or its page, first`);
  const canvasRel = kind === 'canvas' ? shallowest((f) => basename(f) === 'canvas.json') : null;
  const deckRel = kind === 'deck' ? shallowest((f) => basename(f) === 'deck.json') : null;
  const page = kind === 'page' ? shallowest((f) => /\.html?$/i.test(f)) : null;
  const home = dirname(canvasRel ?? deckRel ?? page);
  const files = new Set([canvasRel, deckRel].filter(Boolean));
  const queue = all.filter((f) => /\.html?$/i.test(f) && (home === '.' || f.startsWith(home + sep)));
  const missing = []; const remote = []; const lacks = []; let alsoMissing = false;
  const deck = deckRel ? readJson(join(src, deckRel)) : null;
  const slides = deckSlides(deck);
  for (const id of slides) {
    const rel = join(home, 'slides', `${id}.html`);
    if (!safeId(id) || !queue.includes(rel)) alsoMissing = missing.push(`slide ${id} (deck.json orders it: read ${rel} from the artifact)`);
  }
  // The deck's font faces load from the network.
  for (const f of Object.values(deck?.faces ?? {})) if (typeof f?.href === 'string' && f.href && !remote.includes(f.href)) remote.push(f.href);
  const blobs = {}; const copyFrom = {}; const noAsset = new Set();
  const { assetAt, runtime } = artifactFiles(all);
  queue.forEach((f) => files.add(f));
  // Every asset loaded as a stylesheet, known before any is given its path: a page may name in a script
  // one that another page links or a stylesheet imports. The set grows as each one's imports are read.
  const sheets = new Set(all.filter((f) => TEXT.has(assetExt(join(src, f)))).flatMap((f) => sheetIds(readFileSync(join(src, f), 'utf8'))));
  for (const id of sheets) if (assetAt.has(id)) sheetIds(readFileSync(join(src, assetAt.get(id)), 'utf8')).forEach((x) => sheets.add(x));
  for (let i = 0; i < queue.length; i++) {
    // Where the snapshot holds it, which a stylesheet asset's own relative links start from.
    const from = copyFrom[queue[i]] ?? queue[i];
    const text = readFileSync(join(src, from), 'utf8');
    for (const id of blobIds(text)) {
      if (blobs[id]) continue;
      const at = assetAt.get(id);
      if (!at) {
        if (!noAsset.has(id)) { noAsset.add(id); lacks.push({ asset: id }); missing.push(`asset ${id} (from ${from} as /_blob/${id}: read it from the artifact by its id)`); }
        continue;
      }
      const rel = join(home, 'assets', `${id}${assetExt(join(src, at), sheets.has(id))}`);
      if (extname(rel) === '.css' && !files.has(rel)) queue.push(rel);
      blobs[id] = rel; files.add(rel);
      if (rel !== at) copyFrom[rel] = at;
    }
    for (const ref of references(text)) {
      if (isInline(ref) || blobIds(ref).length) continue;
      if (isRemote(ref)) { if (!remote.includes(ref)) remote.push(ref); continue; }
      let path = ref.replace(/[?#].*$/, '');
      try { path = decodeURIComponent(path); } catch { /* keep it as written */ }
      if (!path) continue;
      const rel = normalize(path.startsWith('/') ? path.slice(1) : join(dirname(from), path));
      if (rel.startsWith('..') || isAbsolute(rel)) { alsoMissing = missing.push(`${ref} (from ${from}: outside the snapshot)`); continue; }
      if (!existsSync(join(src, rel)) || !statSync(join(src, rel)).isFile()) {
        if (basename(rel) === 'support.js' && runtime) { files.add(rel); copyFrom[rel] = runtime; continue; }
        if (basename(rel) !== 'support.js') alsoMissing = true;
        else if (!lacks.some((l) => l.runtime === rel)) lacks.push({ runtime: rel });
        missing.push(`${rel} (from ${from})`); continue;
      }
      if (files.has(rel)) continue;
      files.add(rel);
      if (TEXT.has(extname(rel).toLowerCase())) queue.push(rel);
    }
  }
  // A script loads files too: the runtime saved as support.js fetches React, ReactDOM and Babel from a CDN.
  for (const f of files) {
    if (extname(f).toLowerCase() !== '.js') continue;
    for (const u of scriptLoads(readFileSync(join(src, copyFrom[f] ?? f), 'utf8'))) if (!remote.includes(u)) remote.push(u);
  }
  const dropped = keepRest(src, all, files, copyFrom);
  return { canvas: canvasRel, deck: deckRel, kind, slides, home, files: [...files].sort(), missing, lacks, alsoMissing, remote, blobs, sheets, copyFrom, dropped };
}

// The keep rule. Every other file in the snapshot is kept too (scripts, styles, fonts, canvas and
// deck data, written specs), and so is every other image, unless it is a rendered screenshot: a
// png, jpg or webp a source.json lists as rendered, or one under a screens/, png/ or screenshots/
// folder that no text file in the snapshot names. A file a board loads is already in `files`, so
// it is kept whatever. Adds the kept files to `files`; returns the dropped ones, which save prints.
// source.json and the README are save's own, written afresh, and an asset or support.js is kept
// under the name the boards load it by, not the snapshot's.
const SHOT_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const SHOT_DIRS = new Set(['screens', 'png', 'screenshots']);
const NAMING = new Set(['.html', '.htm', '.css', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.json', '.md', '.txt', '.svg', '.xml', '.yml', '.yaml']);
function keepRest(src, all, files, copyFrom) {
  const record = readJson(join(src, 'source.json'));
  const rendered = [...(record?.screens?.images ?? []), ...(renderedScreens(src)?.images ?? [])];
  const renders = new Set(rendered.map((s) => s?.file).filter((f) => typeof f === 'string').map((f) => normalize(f)));
  const renamed = new Set(Object.values(copyFrom));
  const rest = all.filter((f) => !files.has(f) && !renamed.has(f) && f !== 'source.json' && f !== 'README.md' && basename(f) !== '.DS_Store');
  const isShot = (f) => SHOT_EXT.has(assetExt(join(src, f)));
  let texts = null;
  const named = (f) => {
    texts ??= [...files, ...rest].filter((t) => !RENDER_RECORDS.includes(t) && NAMING.has(extname(t).toLowerCase()))
      .map((t) => readFileSync(join(src, copyFrom[t] ?? t), 'utf8'));
    const name = basename(f); const encoded = encodeURIComponent(name);
    return texts.some((t) => t.includes(name) || t.includes(encoded));
  };
  const dropped = [];
  for (const f of rest) {
    const shot = RENDER_RECORDS.includes(f)
      || (isShot(f) && (renders.has(f) || (dirname(f).split(sep).some((d) => SHOT_DIRS.has(d.toLowerCase())) && !named(f))));
    if (shot) dropped.push(f); else files.add(f);
  }
  return dropped.sort();
}

// ---- a Slides deck ---------------------------------------------------------------------------

// The slide ids deck.json lists, in order.
export const deckSlides = (deck) => (Array.isArray(deck?.order) ? deck.order.filter((id) => typeof id === 'string' && id) : []);

// Slides are drawn at a fixed 1920×1080.
const SLIDE_W = 1920; const SLIDE_H = 1080;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// An <img data-crop="<scale> <x> <y>"> shows its focal point through object-position, which the
// Slides runtime sets from data-crop; written into its style here where the style lacks one.
export function applyCrops(html) {
  return html.replace(/<img\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi, (tag) => {
    const crop = /\sdata-crop\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    const at = /^\s*[\d.]+\s+(-?[\d.]+%)\s+(-?[\d.]+%)\s*$/.exec(crop?.[1] ?? crop?.[2] ?? '');
    if (!at) return tag;
    const pos = `object-position:${at[1]} ${at[2]};`;
    const style = /(\sstyle\s*=\s*)(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    if (!style) return tag.replace(/\s*\/?>$/, (end) => ` style="${pos}"${end}`);
    const css = style[2] ?? style[3];
    if (/(^|;)\s*object-position\s*:/i.test(css)) return tag;
    const q = style[2] !== undefined ? '"' : "'";
    return tag.slice(0, style.index) + `${style[1]}${q}${pos}${css}${q}` + tag.slice(style.index + style[0].length);
  });
}

// The deck's offline viewer: every slide in deck.json order inlined into a 1920×1080 frame, scaled
// to the window, its images at their saved paths and its speaker notes (<aside>) hidden. Inlined
// rather than loaded, so it opens from file://. `slides` is [{id, html}] with blobs already pointed
// at paths relative to the viewer.
export function deckViewer(deck, slides) {
  const fonts = Object.values(deck?.faces ?? {}).map((f) => f?.href).filter((h) => typeof h === 'string' && h);
  return [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${esc(deck?.title ?? 'Slides deck')} (offline copy)</title>`,
    ...fonts.map((h) => `<link rel="stylesheet" href="${esc(h)}">`),
    '<style>',
    '*{margin:0;box-sizing:border-box}',
    'body{background:#2b2724;padding:24px 0}',
    `.frame{width:${SLIDE_W}px;height:${SLIDE_H}px;margin:0 auto 24px;position:relative;overflow:hidden}`,
    `.frame>section{position:relative;width:${SLIDE_W}px;height:${SLIDE_H}px;overflow:hidden}`,
    'section aside{display:none}',
    '</style></head><body>',
    ...slides.map((s) => `<div class="frame" data-slide="${esc(s.id)}">${applyCrops(s.html).trim()}</div>`),
    '<script>',
    `function fit(){var k=Math.min(window.innerWidth-32,${SLIDE_W})/${SLIDE_W};document.querySelectorAll('.frame').forEach(function(f){f.style.zoom=k})}`,
    "addEventListener('resize',fit);fit();",
    '</script>',
    '</body></html>',
    '',
  ].join('\n');
}

// A stylesheet's text moved from one path to another in the folder: each url() and quoted @import
// that names a file by relative path still names the same one.
function moveLinks(css, from, to) {
  const up = relative(dirname(to), dirname(from)).split(sep).map(encodeURIComponent).join('/');
  if (!up) return css;
  const move = (m, before, quoted) => {
    const ref = unquote(quoted).trim();
    if (!ref || ref.startsWith('/') || isInline(ref) || isRemote(ref)) return m;
    const [, path, rest] = /^([^?#]*)([\s\S]*)$/.exec(ref);
    return `${before}"${`${posix.join(up, path)}${rest}`.replace(/"/g, '%22')}"`;
  };
  return css.replace(CSS_URL, move).replace(CSS_IMPORT, move);
}

// A board's or stylesheet's text with each /_blob/<id> pointing at the asset's saved path, relative to it.
export function localiseBlobs(text, file, blobs) {
  return text.replace(BLOB, (m, id) => {
    const to = blobs[id.toLowerCase()];
    return to ? relative(dirname(file), to).split(sep).join('/') : m;
  });
}

// ---- source.json and the README --------------------------------------------------------------

// The URL with its fragment, query and trailing slash dropped and the host lower-cased: two links
// to one artifact compare equal.
export function canonicalUrl(u) {
  try {
    const x = new URL(String(u).trim());
    return `${x.protocol}//${x.host.toLowerCase()}${x.pathname.replace(/\/+$/, '')}`;
  } catch { return String(u ?? '').trim().replace(/[#?].*$/, '').replace(/\/+$/, ''); }
}

// [{key, boards, boardsArg}] from argv: each --boards applies to the --key before it. Its value
// stays whole until withBoards reads it against the canvas, since a board's title may hold commas.
function ticketsFromArgs(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--key') {
      const key = args[++i];
      if (!safeId(key)) fail(`--key needs a ticket key, got ${key ?? 'nothing'}`);
      out.push({ key, boards: [] });
    } else if (args[i] === '--boards') {
      const t = out.at(-1);
      if (!t) fail('--boards must follow the --key it belongs to');
      t.boardsArg = args[++i] ?? '';
    }
  }
  return out;
}

// The board titles one --boards value names. A board is named by its title or its file name
// (`Main.dc.html`), and a title may hold commas, so the longest run of comma-separated pieces that
// names a board is taken before a comma splits it. A name matching no board is refused (exit 2),
// listing the boards; with no boards to match (a single page, a deck, an export) it splits on commas.
export function resolveBoards(value, boards, where = 'canvas.json') {
  const pieces = String(value ?? '').split(',');
  if (!boards.length) return pieces.map((b) => b.trim()).filter(Boolean);
  const find = (n) => boards.find((b) => b.name === n) ?? boards.find((b) => b.file && (b.file === n || basename(b.file) === n));
  const out = []; const unknown = [];
  for (let i = 0; i < pieces.length;) {
    let j = pieces.length; let b = null;
    for (; j > i && !(b = find(pieces.slice(i, j).join(',').trim())); j--);
    if (b) { if (!out.includes(b.name)) out.push(b.name); i = j; continue; }
    if (pieces[i].trim()) unknown.push(pieces[i].trim());
    i++;
  }
  if (unknown.length) {
    fail(`${where} has no board named ${unknown.map((n) => `"${n}"`).join(', ')}; its boards are:\n${boards.map((b) => `board: ${b.name}${b.file ? ` (${b.file})` : ''}`).join('\n')}`);
  }
  return out;
}

// Each ticket's --boards value read against the canvas's boards, so only titles are recorded.
const withBoards = (tickets, boards, where) => tickets.map(({ boardsArg, ...t }) => (boardsArg === undefined ? t : { ...t, boards: resolveBoards(boardsArg, boards, where) }));

function opt(args, name) {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith('--')) fail(`${name} needs a value`);
  return v;
}

const readJson = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };

// Merge one write into an existing source.json: one canvas per folder, so a different URL is
// refused; the tickets already using it are kept, and a ticket written again takes its new boards.
export function mergeSource(prev, next) {
  if (prev?.url && canonicalUrl(prev.url) !== canonicalUrl(next.url)) {
    fail(`this folder already holds ${prev.url}, not ${next.url}: one canvas per folder`);
  }
  const tickets = [...(prev?.tickets ?? [])];
  for (const t of next.tickets) {
    const i = tickets.findIndex((p) => p.key === t.key);
    if (i < 0) tickets.push(t); else tickets[i] = t;
  }
  tickets.sort((a, b) => a.key.localeCompare(b.key, 'en', { numeric: true }));
  // An HTML export's file name and hash describe its version too.
  const from = next.from ? next : prev?.from && String(prev.version) === String(next.version) ? prev : null;
  // What the artifact is (canvas, deck or page), which check reads to decide whether a link blocks.
  const kind = next.kind ?? prev?.kind;
  const slides = next.slides ?? prev?.slides;
  // The boards' folder beside the README, and what the saved files load from other hosts: the
  // README's paths and its offline claim. A write that does not know `remote` keeps it at the same version only.
  const home = next.home ?? prev?.home;
  const remote = next.remote ?? (String(prev?.version) === String(next.version) ? prev?.remote : undefined);
  return {
    url: next.url, version: String(next.version), fetched_at: next.fetched_at,
    ...(from ? { from: from.from, file: from.file, sha256: from.sha256 } : {}),
    ...(kind ? { kind } : {}),
    dir: next.dir ?? prev?.dir ?? null, tickets,
    boards: next.boards ?? prev?.boards ?? [], ...(kind === 'deck' && slides ? { slides } : {}),
    files: next.files ?? prev?.files ?? [], ...(home ? { home } : {}), ...(remote ? { remote } : {}),
  };
}

const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function readme(source) {
  const boards = source.boards ?? [];
  const label = (b) => `${b.name} (${b.width}px)`;
  const forTicket = (t) => {
    if (!t.boards?.length) return boards.length ? boards.map(label).join(', ') : 'all';
    return t.boards.map((n) => { const b = boards.find((x) => x.name === n); return b ? label(b) : n; }).join(', ');
  };
  const deck = source.kind === 'deck';
  // A board's file is relative to its canvas.json, which sits in `home` (project/) beside the README.
  const home = source.home && source.home !== '.' ? source.home.replace(/\/+$/, '') : null;
  const at = (f) => (home ? `${home}/${f}` : f);
  // A record saved before `remote` was kept says nothing about the network rather than guess.
  const hosts = Array.isArray(source.remote) ? remoteHosts(source.remote) : null;
  const network = hosts === null ? '.'
    : hosts.length ? `. The boards need the network: they load files from ${hosts.map((h) => `\`${h}\``).join(', ')}.`
      : ': it renders offline with the files saved beside it.';
  return [
    `# ${deck ? 'Slides deck' : 'Design canvas'}${source.dir ? ` ${source.dir}` : ''}`,
    '',
    ...(source.from === 'export'
      ? [`Saved by \`desk-design\` from ${source.file}, an HTML export of <${source.url}> (sha256 ${source.sha256}),`,
        `version ${source.version}, imported ${source.fetched_at}.`]
      : [`Saved by \`desk-design\` from <${source.url}>, version ${source.version}, fetched ${source.fetched_at}.`]),
    deck
      ? 'Open index.html from this folder: every slide in order at 1920×1080, offline, with its speaker notes hidden.'
      : `Open any board's HTML from ${home ? `\`${home}/\`` : 'this folder'}${network}`,
    source.from === 'export'
      ? 'Do not edit these files by hand. For a newer export, run `desk-design import` on it, then'
      : 'Do not edit these files by hand. When the artifact has a newer version, re-save it with',
    '`desk-design save`, which replaces them.',
    '',
    '| Ticket | Boards |',
    '|---|---|',
    ...(source.tickets ?? []).map((t) => `| ${cell(t.key)} | ${cell(forTicket(t))} |`),
    '',
    ...(deck
      ? ['## Slides', '', ...(source.slides?.length ? source.slides.map((id, i) => `${i + 1}. ${id}`) : ['deck.json orders no slides.'])]
      : ['## Boards', '', ...(boards.length
        ? ['| Board | Width | File |', '|---|---|---|', ...boards.map((b) => `| ${cell(b.name)} | ${b.width}px | ${b.file ? cell(at(b.file)) : '-'} |`)]
        : ['canvas.json names no boards.'])]),
    '',
  ].join('\n');
}

// Write source.json and README.md into dir. Returns the merged source.
export function writeRecord(dir, next) {
  const prev = readJson(join(dir, 'source.json'));
  const source = mergeSource(prev, next);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'source.json'), `${JSON.stringify(source, null, 2)}\n`);
  writeFileSync(join(dir, 'README.md'), readme(source));
  return source;
}

// ---- where canvases live ---------------------------------------------------------------------

export function designDir() {
  let v = null, rel;
  if (!process.env.DESK_DESIGN_DIR) { try { v = E.configValue('design-dir'); } catch { /* no config: the default */ } }
  try { rel = designDirOf(v, process.env.DESK_DESIGN_DIR); } catch (e) { fail(e.message); }
  if (!rel) fail('config §2 "Design canvases directory" is none: this repo does not save design canvases');
  return rel;
}

// Outside a repo desk knows there is no state folder, so no snapshot to restore from.
const stateOrNull = () => { try { return E.stateDir(); } catch { return null; } };

const toplevel = () => {
  try { return execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return fail('not inside a git checkout: run it from the worktree the canvas is committed in'); }
};

// Every saved canvas under <root>/<design dir>: [{path (repo-relative), source}].
export function savedCanvases(root, dir) {
  const base = join(root, dir);
  if (!existsSync(base)) return [];
  return readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory())
    .map((d) => ({ path: `${join(dir, d.name)}/`, source: readJson(join(base, d.name, 'source.json')) }))
    .filter((c) => c.source?.url);
}

export const findSaved = (root, dir, url) => savedCanvases(root, dir).find((c) => canonicalUrl(c.source.url) === canonicalUrl(url)) ?? null;

// ---- save ------------------------------------------------------------------------------------

export function save(src, { root, dir, tickets, epic, url, version, fetchedAt, now = new Date().toISOString() }) {
  if (!existsSync(src) || !statSync(src).isDirectory()) fail(`no snapshot folder at ${src}`);
  const meta = readJson(join(src, 'source.json'));
  url ??= meta?.url; version ??= meta?.version;
  if (!url || version === undefined || version === null || version === '') {
    fail('need the artifact URL and version: pass --url and --version, or save from a snapshot whose source.json has them');
  }
  const existing = findSaved(root, dir, url);
  const name = existing ? basename(existing.path.replace(/\/$/, '')) : (epic ?? meta?.dir ?? tickets[0].key);
  if (!safeId(name)) fail(`not a folder name for a canvas: ${name}`);
  const destRel = `${join(dir, name)}/`;
  const dest = join(root, dir, name);
  const prev = readJson(join(dest, 'source.json'));
  if (prev?.url && canonicalUrl(prev.url) !== canonicalUrl(url)) fail(`${destRel} already holds ${prev.url}: pass --epic to save this canvas elsewhere`);

  const { canvas, deck, kind, slides, home, files, missing, remote, blobs, copyFrom, dropped } = collect(src);
  if (missing.length) fail(`not saved: the snapshot lacks files the boards reference; read them from the artifact too:\n${missing.map((m) => `missing: ${m}`).join('\n')}`, 4);
  const boards = canvas ? parseBoards(readJson(join(src, canvas)) ?? {}) : [];
  // A batch snapshot lists every ticket sharing the canvas, so parallel workers write identical files.
  const all = [...(meta?.tickets ?? [])];
  for (const t of withBoards(tickets, boards, canvas)) { const i = all.findIndex((p) => p.key === t.key); if (i < 0) all.push(t); else if (t.boards.length) all[i] = t; }
  // A deck is read through the viewer save writes beside its project folder.
  const viewer = deck ? 'index.html' : null;
  const saved = viewer ? [...new Set([...files, viewer])].sort() : files;

  // A re-save replaces the old version's files, so none outlive it. Screens are never saved: render
  // draws them on demand, so what an earlier render left in the folder goes.
  for (const f of prev?.files ?? []) {
    const p = normalize(join(dest, f));
    if (!saved.includes(f) && p.startsWith(dest + sep) && existsSync(p)) rmSync(p);
  }
  clearRenders(dest, prev?.screens, renderedScreens(dest));
  for (const f of files) {
    mkdirSync(dirname(join(dest, f)), { recursive: true });
    const from = join(src, copyFrom[f] ?? f);
    if (TEXT.has(extname(f).toLowerCase())) {
      const text = readFileSync(from, 'utf8');
      const local = localiseBlobs(copyFrom[f] && extname(f) === '.css' ? moveLinks(text, copyFrom[f], f) : text, f, blobs);
      if (local !== text) { writeFileSync(join(dest, f), local); continue; }
    }
    copyFileSync(from, join(dest, f));
  }
  if (viewer) {
    const html = slides.map((id) => ({ id, html: localiseBlobs(readFileSync(join(src, home, 'slides', `${id}.html`), 'utf8'), viewer, blobs) }));
    writeFileSync(join(dest, viewer), deckViewer(readJson(join(src, deck)), html));
  }
  const fromExport = meta?.from && String(meta.version) === String(version) ? { from: meta.from, file: meta.file, sha256: meta.sha256 } : {};
  const source = writeRecord(dest, {
    url, version, fetched_at: fetchedAt ?? meta?.fetched_at ?? now, dir: name, kind, tickets: all, boards, files: saved,
    home: home.split(sep).join('/'), remote, ...(deck ? { slides } : {}), ...fromExport,
  });
  // Saved into a checkout, the design stays out of what a commit picks up, as an unpacked one does: it
  // goes on its design ref (publish), never a branch. A folder the branch already tracks stays tracked.
  // So no commit carries its fonts and images, which a repo's CI may refuse outside its asset folders.
  excludeFromGit(root, `/${dir.split(sep).join('/').replace(/\/+$/, '')}/`);
  return { path: destRel, source, files: saved, remote, dropped, reused: !!existing, previous: prev?.version ?? null };
}

// What a save wrote at the head of a saved folder's .gitignore, before designs moved to design refs,
// to keep the folder's binary files (fonts, images) out of its commit.
const IGNORE_HEAD = '# Written by desk-design save, which rewrites it on every save.';
// One .gitignore line matching exactly one file, relative to the folder the .gitignore sits in.
const ignoreLine = (f) => `/${f.replace(/[\\*?[!#]/g, '\\$&').replace(/ $/, '\\ ')}`;

// A folder committed by such a save lacks, in any other checkout, the binary files its .gitignore
// lists. render and compare copy them back from the artifact's snapshot under <state>/designs/ when it
// holds the saved version, and exit 4 naming them when it does not. Returns the files copied.
export function restoreBinaries(dir, { state } = {}) {
  const at = join(dir, '.gitignore');
  const listed = existsSync(at) && readFileSync(at, 'utf8').startsWith(IGNORE_HEAD) ? new Set(readFileSync(at, 'utf8').split('\n')) : new Set();
  const source = readJson(join(dir, 'source.json'));
  const lacking = (source?.files ?? []).filter((f) => listed.has(ignoreLine(f)) && !existsSync(join(dir, f)));
  if (!lacking.length) return [];
  const snap = state && source?.url ? snapshotOf(state, source.url) : null;
  const same = !!snap && String(readJson(join(snap, 'source.json'))?.version) === String(source.version);
  const copyFrom = same ? collect(snap).copyFrom : {};
  const from = (f) => join(snap, copyFrom[f] ?? f);
  if (!same || !lacking.every((f) => existsSync(from(f)))) {
    fail(`${dir} lacks ${lacking.join(', ')}, which save keeps out of the commit, and no snapshot of version ${source.version} under ${state ? join(state, 'designs') : 'the state folder'} holds them: snapshot the artifact again and save it in this checkout (desk-design save)`, 4);
  }
  for (const f of lacking) { mkdirSync(dirname(join(dir, f)), { recursive: true }); copyFileSync(from(f), join(dir, f)); }
  return lacking;
}

// Whether a link names a claude.ai artifact (a Claude Design project or a published page), which
// serves the runtime and assets a copy may lack.
export function isArtifactUrl(u) {
  try { const x = new URL(String(u)); return /(^|\.)claude\.ai$/i.test(x.hostname) && ARTIFACT_PATH.test(x.pathname); } catch { return false; }
}

// Completes a copy whose only missing files are those `collect` lists as `lacks`, laid out as save
// lays them: `runtime` (the artifact's dc-runtime.js) at each support.js path the boards load, and
// each of `assets` (id -> bytes) as <home>/assets/<id><ext> with the boards pointed at it.
// Returns the files written.
export function fillCopy(dir, { runtime = null, assets = {} } = {}) {
  const { home, lacks, sheets } = collect(dir);
  const wrote = [];
  for (const l of lacks) {
    if (l.runtime && runtime) { mkdirSync(dirname(join(dir, l.runtime)), { recursive: true }); writeFileSync(join(dir, l.runtime), runtime); wrote.push(l.runtime); }
    if (l.asset && assets[l.asset]) {
      const bare = join(dir, home, 'assets', l.asset);
      mkdirSync(dirname(bare), { recursive: true });
      writeFileSync(bare, assets[l.asset]);
      const rel = join(home, 'assets', `${l.asset}${assetExt(bare, sheets.has(l.asset))}`);
      if (join(dir, rel) !== bare) renameSync(bare, join(dir, rel));
      wrote.push(rel);
    }
  }
  // As save does, every file the boards load under another name than the copy holds it by (an asset
  // already in the copy, support.js from a dc-runtime.js) is put where the boards are pointed.
  const { files, blobs, copyFrom } = collect(dir);
  for (const [rel, from] of Object.entries(copyFrom)) {
    if (existsSync(join(dir, rel))) continue;
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    if (extname(rel) === '.css') writeFileSync(join(dir, rel), moveLinks(readFileSync(join(dir, from), 'utf8'), from, rel));
    else copyFileSync(join(dir, from), join(dir, rel));
    wrote.push(rel);
  }
  for (const f of files.filter((x) => TEXT.has(extname(x).toLowerCase()))) {
    const text = readFileSync(join(dir, f), 'utf8');
    const local = localiseBlobs(text, f, blobs);
    if (local !== text) writeFileSync(join(dir, f), local);
  }
  return [...new Set(wrote)].sort();
}

// The artifact reader migrate uses: desk never reads claude.ai, so what a session read of the artifact
// with the Artifact tool, its snapshot under <state>/designs/, supplies the runtime and assets a copy
// lacks. -> {ok: true, runtime, assets} | {ok: false, why}
export const snapshotReader = (state) => (url, { runtime = false, assets = [] }) => {
  const snaps = state ? snapshotsOf(state, url) : [];
  if (!snaps.length) return { ok: false, why: `no snapshot of it under ${state ? join(state, 'designs') : 'the state folder'}: read the artifact there in an interactive session (/desk-design), then migrate again` };
  // The first snapshot holding everything asked for: another of the same artifact may lack some.
  let short = null;
  for (const snap of snaps) {
    const all = walkFiles(snap);
    const { assetAt, runtime: rtAt } = artifactFiles(all);
    const rt = runtime ? rtAt ?? all.filter((f) => basename(f) === 'support.js').sort((a, b) => a.length - b.length)[0] : null;
    const absent = [...(runtime && !rt ? [RUNTIME] : []), ...assets.filter((id) => !assetAt.has(id)).map((id) => `asset ${id}`)];
    if (!absent.length) return { ok: true, runtime: rt ? readFileSync(join(snap, rt)) : null, assets: Object.fromEntries(assets.map((id) => [id, readFileSync(join(snap, assetAt.get(id)))])) };
    short ??= `its snapshot at ${snap} lacks ${absent.join(', ')}`;
  }
  return { ok: false, why: `${short}${snaps.length > 1 ? `, and no other of its ${snaps.length} snapshots holds them all` : ''}: read them from the artifact into it in an interactive session (/desk-design), then migrate again` };
};

// ---- import (a design's HTML export) -----------------------------------------------------------

// Every URL a page loads: a src or poster, each srcset candidate, a stylesheet, icon, preload or
// manifest <link>'s href, an SVG <image> or <use>'s href, an <object>'s data, CSS url() and @import,
// and a script's import of a quoted URL, in the order the page names them. An <a>'s href, or a
// canonical <link>, is a link rather than a load. A template binding names no file, unless it sits
// in a URL to another host. Attributes are read only in tags, and a script's body only for its
// imports: an inline runtime's `img.src = u` is code, not a load. The page is read once, left to
// right, so a `<!--` in a script, a stylesheet or an attribute's value never hides what follows it.
const PART = /<!--[\s\S]*?(?:-->|$)|(<script\b(?:"[^"]*"|'[^']*'|[^'">])*>)([\s\S]*?)(?:<\/script\s*>|$)|<style\b(?:"[^"]*"|'[^']*'|[^'">])*>[\s\S]*?(?:<\/style\s*>|$)|<[a-z](?:"[^"]*"|'[^']*'|[^'">])*>/gi;
const TAG = /<([a-z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
const ATTR = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?/g;
// A static import or a re-export names its URL after `from`, which a minifier runs up against the
// clause (`import{a}from"u"`, `export*from"u"`); a side-effect import and import() name it straight away.
const IMPORT = /(?<![\w$.'"`-])(?:import\s*(?:\(\s*|(?=["']))|(?:import|export)\s*[\w$*{}\s,]*?(?<=[\s}*])from\s*)(["'])([^"'\n]+)\1/g;
const SVG_HREF = new Set(['image', 'use', 'feimage']);
// A srcset's URLs: each candidate's URL is its run of non-space characters, so a data: URL's comma
// stays in it; a trailing comma ends the candidate, else its descriptors run to the next comma.
function candidates(set) {
  const out = [];
  let rest = set;
  while ((rest = rest.replace(/^[\s,]+/, ''))) {
    const word = /^\S+/.exec(rest)[0];
    const url = word.replace(/,+$/, '');
    out.push(url);
    rest = rest.slice(word.length);
    if (url === word) rest = rest.replace(/^[^,]*/, '');
  }
  return out;
}
export function loads(text) {
  const found = [];
  const add = (at, r) => { const v = String(r ?? '').trim(); if (v && (!v.includes('{{') || isRemote(v))) found.push({ at, v }); };
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  const scripts = [];
  const markup = text.replace(PART, (m, open, body, at) => {
    if (m.startsWith('<!--')) return blank(m);
    if (open === undefined) return m;
    scripts.push({ open, body, at: at + open.length });
    return open + blank(body) + m.slice(open.length + body.length);
  });
  for (const t of markup.matchAll(TAG)) {
    const tag = t[1].toLowerCase();
    const attrs = new Map([...t[2].matchAll(ATTR)].map((m) => [m[1].toLowerCase(), m[2] ?? m[3] ?? m[4] ?? '']));
    const at = t.index;
    for (const a of ['src', 'poster']) if (attrs.has(a)) add(at, attrs.get(a));
    for (const a of ['srcset', 'imagesrcset']) if (attrs.has(a)) for (const u of candidates(attrs.get(a))) add(at, u);
    if (tag === 'link' && /\b(?:stylesheet|icon|preload|modulepreload|manifest)\b/i.test(attrs.get('rel') ?? '')) add(at, attrs.get('href'));
    if (SVG_HREF.has(tag)) add(at, attrs.get('href') ?? attrs.get('xlink:href'));
    if (tag === 'object') add(at, attrs.get('data'));
  }
  for (const s of scripts) {
    const type = /\stype\s*=\s*["']?([^"'\s>]*)/i.exec(s.open)?.[1].toLowerCase() ?? '';
    if (type && type !== 'module' && !/javascript|ecmascript/.test(type)) continue;
    for (const m of s.body.matchAll(IMPORT)) add(s.at + m.index, m[2]);
  }
  for (const re of [CSS_URL, CSS_IMPORT]) for (const m of markup.matchAll(re)) add(m.index, unquote(m[2]));
  return [...new Set(found.sort((a, b) => a.at - b.at).map((f) => f.v))];
}

const SELF_CONTAINED = /^(?:data|blob|about|javascript):/i;

// Takes an exported design (one self-contained HTML page) as a single-page snapshot under
// <state>/designs/, in the folder already holding the artifact or <EPIC or first key>. Its version is
// the file's modified time, kept while the content is unchanged and told apart by hash when a
// different file has the same time. A page that loads anything but a data: or blob: URL is refused
// before anything is written.
export function importExport(file, { state, url, tickets, epic, now = new Date().toISOString() }) {
  if (!existsSync(file) || !statSync(file).isFile()) fail(`no export file at ${file}`);
  if (!url) fail('import needs --url: the artifact the export was downloaded from');
  if (!tickets.length) fail('import needs at least one --key');
  const bytes = readFileSync(file);
  const external = loads(bytes.toString('utf8')).find((r) => !SELF_CONTAINED.test(r) && !r.startsWith('#'));
  if (external) fail(`not imported: ${basename(file)} is not a self-contained page: it loads ${external}. Export the design again as one HTML file, or snapshot the artifact`, 4);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const held = snapshotOf(state, url);
  const name = held ? basename(held) : (epic ?? tickets[0].key);
  if (!safeId(name)) fail(`not a folder name for a design: ${name}`);
  const dest = held ?? join(state, 'designs', name);
  const prev = readJson(join(dest, 'source.json'));
  if (prev?.url && canonicalUrl(prev.url) !== canonicalUrl(url)) fail(`${dest} already holds ${prev.url}: pass --epic to import this design elsewhere`);
  const mtime = statSync(file).mtime.toISOString();
  const version = prev?.sha256 === sha256 ? String(prev.version)
    : prev && String(prev.version).split('+')[0] === mtime ? `${mtime}+${sha256.slice(0, 12)}` : mtime;
  // The export is the whole design: whatever an earlier snapshot held beside it goes.
  if (existsSync(dest)) for (const f of readdirSync(dest)) if (f !== 'source.json') rmSync(join(dest, f), { recursive: true, force: true });
  mkdirSync(join(dest, 'project'), { recursive: true });
  writeFileSync(join(dest, 'project', 'index.html'), bytes);
  const source = writeRecord(dest, {
    url, version, fetched_at: now, dir: prev?.dir ?? name, kind: 'page', tickets, from: 'export', file: basename(file), sha256, boards: [], files: ['project/index.html'],
    home: 'project', remote: [],
  });
  return { path: dest, source, previous: prev?.version ?? null };
}

// ---- status (AC: a newer version) --------------------------------------------------------------

export function status(target, version, { root, dir } = {}) {
  let source;
  if (/^https?:\/\//i.test(target)) source = findSaved(root, dir, target)?.source;
  else source = readJson(join(target, 'source.json'));
  if (!source) return { state: 'unsaved' };
  return { state: String(source.version) === String(version) ? 'current' : 'newer', saved: String(source.version), source };
}

// ---- render (each board at the width it was drawn for) -----------------------------------------

// Where render writes, inside the saved folder: never saved, and ignored by git wherever it sits.
export const SCREENS = 'screens';
// What render writes into screens/ besides the images: the record listing them and its .gitignore.
const RENDER_RECORDS = ['screens.json', '.gitignore'].map((f) => join(SCREENS, f));
export const NOT_DRAWN = 'not drawn by the designer';
// A single page names no width of its own: with no width asked for, it renders at this one.
export const PAGE_WIDTH = 1280;

// A --widths value ("390,1280" or "390px 1280px") as ascending widths in pixels.
export function parseWidths(value) {
  if (value === undefined || value === null) return [];
  const ws = String(value).split(/[\s,]+/).filter(Boolean).map((v) => {
    const n = Number(v.replace(/px$/i, ''));
    return Number.isInteger(n) && n > 0 ? n : fail(`--widths takes widths in pixels, not ${v}`);
  });
  return [...new Set(ws)].sort((a, b) => a - b);
}

// A board's name as a file name: lower-case words joined by `-`, numbered on a clash with any name
// already given, so two boards never share a file.
export function screenNames(boards) {
  const used = new Set();
  return boards.map((b) => {
    const base = String(b.name).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'board';
    let name = base;
    for (let n = 2; used.has(name); n++) name = `${base}-${n}`;
    used.add(name);
    return name;
  });
}

// What to render: each board once at the width it was drawn for, and at each width asked for, which
// is labelled not drawn by the designer for every board not drawn at it. A board with no width of its
// own (a single page's) renders at the widths asked for, else at PAGE_WIDTH.
export function renderPlan(boards, asked = []) {
  const names = screenNames(boards);
  const shots = boards.flatMap((b, i) => {
    const own = Number.isFinite(b.width) ? [b.width] : asked.length ? [] : [PAGE_WIDTH];
    return [...new Set([...own, ...asked])].sort((x, y) => x - y)
      .map((width) => ({ board: b.name, screen: names[i], width, file: `${SCREENS}/${names[i]}@${width}.png`, drawn: b.width === width }));
  });
  const widths = [...new Set(shots.map((s) => s.width))].sort((x, y) => x - y).map((width) => {
    const at = shots.filter((s) => s.width === width);
    return { width, asked: asked.includes(width), drawn: at.filter((s) => s.drawn).map((s) => s.board), not_drawn: at.filter((s) => !s.drawn).map((s) => s.board) };
  });
  return { shots, widths };
}

const TYPES = {
  '.html': 'text/html', '.htm': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
};

// The saved folder over HTTP on a loopback port, so module scripts and fonts load as they would
// from the artifact (file:// refuses both); a file outside it, or missing, is a 404.
// A saved /_blob/ asset has no extension, so its type comes from what the page asked for: a
// stylesheet served as application/octet-stream is dropped, and the board paints unstyled.
const DEST_TYPES = { style: 'text/css', script: 'text/javascript' };

export function serve(dir) {
  const server = createServer((req, res) => {
    let rel;
    try { rel = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname).slice(1)); } catch { rel = '..'; }
    const p = join(dir, rel);
    if (rel.startsWith('..') || isAbsolute(rel) || !existsSync(p) || !statSync(p).isFile()) { res.writeHead(404); res.end(); return; }
    const type = TYPES[extname(p).toLowerCase()] ?? DEST_TYPES[req.headers['sec-fetch-dest']] ?? 'application/octet-stream';
    res.writeHead(200, { 'content-type': type });
    res.end(readFileSync(p));
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ server, origin: `http://127.0.0.1:${server.address().port}/` })));
}

// The design tool's own host (claude.ai, or the host the artifact URL names), which serves a board's
// runtime, fonts and assets only to a signed-in browser. A saved board that still asks it for a file
// does not render offline.
export function callsHome(url, artifactUrl) {
  const host = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return null; } };
  const h = host(url);
  if (!h) return false;
  const own = artifactUrl ? host(artifactUrl) : null;
  return /(^|\.)claude\.ai$/.test(h) || (!!own && h === own);
}

// A request for a template binding the runtime has not filled in yet (`<img src="{{logo}}">` outside
// a <template>): the browser fetches the literal before the runtime sets the real file, so its 404
// names no file, as `references` already treats it when saving.
export function unbound(url) {
  let u = String(url ?? '');
  try { u = decodeURIComponent(u); } catch { /* keep it as written */ }
  return u.includes('{{');
}

// One page at a width, loaded and settled with its fonts ready. A request to the design tool's host
// is refused before it leaves the machine. `bad` lists every file that failed to load, named
// relative to `origin` where it is served from there.
// With `offline`, every request to another host is refused too, and listed in `blocked` rather than
// `bad`: what is checked is the folder's own files.
async function openAt(browser, url, width, { height, origin, artifact, offline = false }) {
  const page = await browser.newPage({ viewport: { width, height } });
  const bad = []; const blocked = [];
  const name = (u) => (origin && u.startsWith(origin) ? decodeURIComponent(u.slice(origin.length).replace(/[?#].*$/, '')) : u);
  const elsewhere = (u) => /^(?:https?|wss?):$/.test(u.protocol) && !u.href.startsWith(origin) && !callsHome(u.href, artifact);
  if (offline) await page.route(elsewhere, (r) => { blocked.push(r.request().url()); return r.abort(); });
  await page.route((u) => callsHome(u.href, artifact), (r) => {
    bad.push(`${r.request().url()} (a request to the design tool's host, which a saved canvas must not make)`);
    return r.abort();
  });
  page.on('requestfailed', (r) => { if (!callsHome(r.url(), artifact) && !unbound(r.url()) && !blocked.includes(r.url())) bad.push(`${name(r.url())} (${r.failure()?.errorText ?? 'failed'})`); });
  page.on('response', (r) => { if (r.status() >= 400 && !/\/favicon\.ico$/.test(r.url()) && !unbound(r.url())) bad.push(`${name(r.url())} (HTTP ${r.status()})`); });
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready.then(() => true));
  return { page, bad, blocked };
}

// A board's file, relative to the saved folder: exit 2 when it names none inside the folder, 4
// (`verb` opening the message) when the file is not there.
function boardFile(dir, home, b, verb) {
  const rel = b.file && normalize(join(home, b.file));
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) fail(`board "${b.name}" names no file inside ${dir}`);
  if (!existsSync(join(dir, rel))) fail(`${verb}: board "${b.name}" is ${rel}, which is not in ${dir}`, 4);
  return rel;
}

const servedAt = (origin, rel) => origin + rel.split(sep).map(encodeURIComponent).join('/');

// The browser render and compare drive, or exit 6 naming what is missing and the design's link, so
// a worker parks on it rather than building without the boards.
async function launch(chromium, url) {
  try { return await chromium.launch(); } catch (e) {
    const why = String(e?.message ?? e).split('\n').find((l) => l.trim())?.trim() ?? 'it would not start';
    return fail(`no browser to render the design with: ${why}. Re-run desk-skills' ./install.sh to install desk's Playwright and its Chromium; until then park naming the missing browser and the Claude Design link ${url}, and do not build from a guess`, 6);
  }
}

// What render last wrote into <dir>/screens/, or null when nothing is rendered there.
export const renderedScreens = (dir) => readJson(join(dir, SCREENS, 'screens.json'));

// Removes what a render wrote into <dir>/screens/: the images each record lists (screens.json, or an
// older source.json's screens), the record and its .gitignore, then the folder once it is empty. An
// image of the design's own that save kept there stays.
function clearRenders(dir, ...records) {
  const out = join(dir, SCREENS);
  if (!existsSync(out)) return;
  const listed = records.flatMap((r) => r?.images ?? []).map((s) => s?.file).filter((f) => typeof f === 'string');
  for (const f of [...listed, ...RENDER_RECORDS]) {
    const p = normalize(join(dir, f));
    if (p.startsWith(out + sep) && existsSync(p) && !lstatSync(p).isDirectory()) rmSync(p);
  }
  if (!readdirSync(out).length) rmSync(out, { recursive: true });
}

// Whether a loaded page shows anything: some text, or an element with a size.
const painted = (page) => page.evaluate(() => !!document.body && (document.body.innerText.trim() !== ''
  || [...document.body.querySelectorAll('*')].some((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; })));

// Renders each board from disk, at the width it was drawn for and at each of `widths`, all or
// nothing: a board that fails to load a file, or paints nothing, fails the render naming the board
// and the file, and no image is written. The images replace whatever screens/ held, beside a
// screens.json listing them and a .gitignore that keeps the folder out of git. `chromium` is
// Playwright's. `state` is the state folder whose snapshots restoreBinaries reads. Returns the
// screens.json record.
export async function render(dir, { chromium, state, widths = [], now = new Date().toISOString(), height = 900 }) {
  const source = readJson(join(dir, 'source.json'));
  if (!source?.url) fail(`no saved canvas at ${dir}: render a folder desk-design save wrote`);
  restoreBinaries(dir, { state });
  const { canvas, deck, home, files } = collect(dir);
  if (deck) fail(`${dir} is a Slides deck, drawn at a fixed 1920×1080: open its index.html rather than rendering it`);
  // A single-page artifact's pages have no width of their own.
  const boards = canvas ? parseBoards(readJson(join(dir, canvas)) ?? {})
    : files.filter((f) => /\.html?$/i.test(f) && dirname(f) === home).map((f) => ({ name: basename(f).replace(/\.html?$/i, ''), width: null, file: basename(f) }));
  if (!boards.length) fail(`${canvas} names no boards: nothing to render`);
  const plan = renderPlan(boards, widths);
  const names = screenNames(boards);
  const pages = new Map(boards.map((b, i) => [names[i], boardFile(dir, home, b, 'not rendered')]));
  // A screen is never written over a file of the design's own, such as an image a board loads.
  const own = new Set(files);
  const clash = plan.shots.find((s) => own.has(normalize(s.file)));
  if (clash) fail(`not rendered: board "${clash.board}" at ${clash.width}px would be written over ${clash.file}, a file of the design's own: rename that file in the design and save it again`);
  const { server, origin } = await serve(dir);
  const images = [];
  let browser = null;
  try {
    browser = await launch(chromium, source.url);
    for (const shot of plan.shots) {
      const rel = pages.get(shot.screen);
      const { page, bad } = await openAt(browser, servedAt(origin, rel), shot.width, { height, origin, artifact: source.url });
      if (bad.length) fail(`not rendered: board "${shot.board}" (${rel}) at ${shot.width}px could not load ${[...new Set(bad)].join(', ')}`, 4);
      if (!(await painted(page))) fail(`not rendered: board "${shot.board}" (${rel}) at ${shot.width}px painted nothing`, 4);
      // Animations and the caret are stilled, so the same design renders the same bytes each time.
      images.push({ ...shot, png: await page.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide' }) });
      await page.close();
    }
  } finally {
    await browser?.close();
    server.close();
  }
  // Every board rendered: replace the previous screens.
  const out = join(dir, SCREENS);
  clearRenders(dir, source.screens, renderedScreens(dir));
  mkdirSync(out, { recursive: true });
  // Ignores what render wrote, by name, so an image of the design's own kept in screens/ stays tracked.
  writeFileSync(join(out, '.gitignore'), `${['.gitignore', 'screens.json', ...images.map((s) => basename(s.file))].map((f) => `/${f}`).join('\n')}\n`);
  for (const s of images) writeFileSync(join(dir, s.file), s.png);
  const screens = {
    version: String(source.version), rendered_at: now, asked: widths, widths: plan.widths,
    images: images.map(({ png, ...s }) => s),
  };
  writeFileSync(join(out, 'screens.json'), `${JSON.stringify(screens, null, 2)}\n`);
  return screens;
}

// Whether a design folder renders from its own files alone: each board (a deck's index.html, a
// single page's pages, or every HTML file of a folder with no canvas, deck or page) loaded with every
// request to another host refused. A file the folder lacks, a board that fails to load, or one that
// paints nothing although nothing it asked for was refused, fails it. Writes nothing.
// -> {ok: true, pages} | {ok: false, why, missing?}, missing the files it lacks where that is the
// failure. Exit 6 as render when there is no browser.
export async function checkCopy(dir, { chromium, height = 900 }) {
  const source = readJson(join(dir, 'source.json'));
  let shape = null;
  try { shape = collect(dir); } catch { /* no canvas, deck or page: its HTML files are its pages */ }
  if (shape?.missing.length) return { ok: false, why: `missing ${shape.missing.join(', ')}`, missing: shape.missing };
  let pages;
  if (shape?.canvas) {
    const boards = parseBoards(readJson(join(dir, shape.canvas)) ?? {});
    try { pages = boards.map((b) => ({ rel: boardFile(dir, shape.home, b, 'missing'), width: Number.isFinite(b.width) ? b.width : PAGE_WIDTH })); }
    catch (e) { return { ok: false, why: e.message }; }
  } else if (shape?.deck) {
    // A deck is read through the index.html save writes beside it: without one it shows nothing.
    if (!existsSync(join(dir, 'index.html'))) return { ok: false, why: 'missing index.html, the page that shows the deck' };
    pages = [{ rel: 'index.html', width: SLIDE_W }];
  }
  else {
    const html = walkFiles(dir).filter((f) => /\.html?$/i.test(f));
    pages = (shape ? html.filter((f) => dirname(f) === shape.home) : html).map((rel) => ({ rel, width: PAGE_WIDTH }));
  }
  if (!pages.length) return { ok: true, pages: 0 };
  const { server, origin } = await serve(dir);
  let browser = null;
  try {
    browser = await launch(chromium, source?.url ?? dir);
    for (const p of pages) {
      let opened;
      try { opened = await openAt(browser, servedAt(origin, p.rel), p.width, { height, origin, artifact: source?.url, offline: true }); }
      catch (e) { return { ok: false, why: `${p.rel} did not load (${String(e?.message ?? e).split('\n')[0]})` }; }
      const { page, bad, blocked } = opened;
      if (bad.length) return { ok: false, why: `${p.rel} could not load ${[...new Set(bad)].join(', ')}` };
      const shows = await painted(page);
      await page.close();
      if (!shows && !blocked.length) return { ok: false, why: `${p.rel} painted nothing` };
    }
  } finally {
    await browser?.close();
    server.close();
  }
  return { ok: true, pages: pages.length };
}

// ---- compare (each board beside its Storybook story) ---------------------------------------------

// The stories a Storybook index lists, index.json (Storybook 7 on) or stories.json (6), as
// [{id, title, name}], with docs pages left out.
export function storyEntries(index) {
  return Object.values(index?.entries ?? index?.stories ?? {})
    .filter((e) => e && typeof e.id === 'string' && (e.type ?? 'story') === 'story')
    .map((e) => ({ id: e.id, title: String(e.title ?? e.kind ?? ''), name: String(e.name ?? e.story ?? '') }));
}

const squash = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');

// A board drawn once per viewport width carries that width as a final suffix (`Hero 390`,
// `Hero-1440`, `Hero @ 768px`): its name without it, and the width, else null.
export function widthSuffix(name) {
  const m = /^(.*?[^\s\-_@/|·])[\s\-_@/|·]+(\d+)(?:px)?$/i.exec(String(name ?? ''));
  return m && squash(m[1]) ? { base: m[1], width: Number(m[2]) } : null;
}

// Each board's story: the one whose id, or title and name, reads as the board's name once case,
// spaces and punctuation are dropped, else a story whose title does (its last segment counts, so
// `Checkout/OrderSummary` is the board `Order summary`), taking the one named Default where there is
// one, else the first. A board whose full name matches no story is looked up again by its name
// without a trailing width (widthSuffix), where that width is the one the board was drawn at, so
// `Step 2` is never read as a 2px board. [{board, story | null, by: 'story' | 'title' | null}]
export function matchStories(boards, stories) {
  const last = (t) => t.split('/').at(-1);
  const lookup = (name) => {
    const k = squash(name);
    if (!k) return { story: null, by: null };
    const exact = stories.find((s) => squash(s.id) === k || squash(`${s.title} ${s.name}`) === k || squash(`${last(s.title)} ${s.name}`) === k);
    if (exact) return { story: exact, by: 'story' };
    const titled = stories.filter((s) => squash(s.title) === k || squash(last(s.title)) === k);
    const story = titled.find((s) => /^(default|primary)$/.test(squash(s.name))) ?? titled[0] ?? null;
    return { story, by: story ? 'title' : null };
  };
  return boards.map((board) => {
    const full = lookup(board.name);
    if (full.story) return { board, ...full };
    const suffix = widthSuffix(board.name);
    const bare = suffix && suffix.width === board.width ? lookup(suffix.base) : null;
    return { board, ...(bare?.story ? bare : full) };
  });
}

// The built Storybook to shoot stories from, served here.
async function storybookAt(target) {
  const index = ['index.json', 'stories.json'].map((f) => join(target, f)).find((p) => existsSync(p));
  if (!index) fail(`no built Storybook at ${target}: it holds no index.json or stories.json; run §4 Storybook first`, 3);
  const { server, origin } = await serve(target);
  return { origin, index: readJson(index), close: () => server.close() };
}

// Shoots each board beside its matching story at the board's own width and each of `widths`, into <out> as
// canvas-<board>-<width>.png and built-<board>-<width>.png, the names desk-pr's canvas table uses. A
// board no story matches is listed, not shot. A board that fails to load a file, or a story that
// shows Storybook's error screen, fails the run and writes nothing. Requests a story makes that fail
// are returned as notes: a story may load what its mocks do not serve.
export async function compare(dir, { chromium, state, storybook, out, widths = [], boards = [], height = 900 }) {
  const source = readJson(join(dir, 'source.json'));
  if (!source?.url) fail(`no saved canvas at ${dir}: compare a folder desk-design save wrote`);
  restoreBinaries(dir, { state });
  const { canvas, home } = collect(dir);
  if (!canvas) fail(`${dir} is a single page with no boards: compare it with the build by hand`);
  const all = parseBoards(readJson(join(dir, canvas)) ?? {});
  const names = screenNames(all);
  // `boards` is the --boards value, or a list of board names: each read as resolveBoards reads it.
  const only = [...new Set([boards].flat().flatMap((n) => resolveBoards(n, all, canvas)))];
  const chosen = all.map((b, i) => ({ ...b, screen: names[i] })).filter((b) => !only.length || only.includes(b.name));
  if (!chosen.length) fail(`${canvas} names no boards: nothing to compare`);
  const sb = await storybookAt(storybook);
  const matches = matchStories(chosen, storyEntries(sb.index));
  let served = null; let browser = null;
  const pairs = [];
  try {
    served = await serve(dir);
    browser = await launch(chromium, source.url);
    for (const { board: b, story, by } of matches) {
      if (!story) continue;
      const rel = boardFile(dir, home, b, 'not compared');
      const shots = [];
      for (const width of [...new Set([...widths, b.width])].filter(Number.isFinite).sort((x, y) => x - y)) {
        const c = await openAt(browser, servedAt(served.origin, rel), width, { height, origin: served.origin, artifact: source.url });
        if (c.bad.length) fail(`not compared: board "${b.name}" (${rel}) at ${width}px could not load ${[...new Set(c.bad)].join(', ')}`, 4);
        const canvasPng = await c.page.screenshot({ fullPage: true });
        await c.page.close();
        const s = await openAt(browser, `${sb.origin}iframe.html?id=${encodeURIComponent(story.id)}&viewMode=story`, width, { height, origin: sb.origin, artifact: source.url });
        if (await s.page.evaluate(() => /\bsb-show-(errordisplay|nopreview)\b/.test(document.body?.className ?? ''))) {
          fail(`not compared: story ${story.id} (for board "${b.name}") shows Storybook's error screen at ${width}px`, 4);
        }
        const root = s.page.locator('#storybook-root, #root').first();
        const builtPng = (await root.count()) && (await root.boundingBox())?.height ? await root.screenshot() : await s.page.screenshot({ fullPage: true });
        await s.page.close();
        shots.push({ width, drawn: b.width === width, canvas: `canvas-${b.screen}-${width}.png`, built: `built-${b.screen}-${width}.png`, pngs: [canvasPng, builtPng], notes: [...new Set(s.bad)] });
      }
      pairs.push({ board: b.name, story, by, shots });
    }
  } finally {
    await browser?.close();
    served?.server.close();
    sb.close();
  }
  mkdirSync(out, { recursive: true });
  for (const p of pairs) for (const s of p.shots) { writeFileSync(join(out, s.canvas), s.pngs[0]); writeFileSync(join(out, s.built), s.pngs[1]); }
  return {
    pairs: pairs.map((p) => ({ ...p, shots: p.shots.map(({ pngs, ...s }) => s) })),
    unmatched: matches.filter((m) => !m.story).map((m) => m.board.name),
  };
}

// ---- check (the lint finding) -----------------------------------------------------------------

// The text split at its `h2. Name` (Jira wiki) or `## Name` headings: [{name, lines: [{n, text}]}],
// what comes before the first heading under '', emphasis dropped from names. Text with any `hN.`
// heading is wiki markup, where `# item` is a numbered list item (desk-jira writes markdown's
// `1. item` that way), so only `hN.` heads it.
export function sections(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const head = lines.some((l) => /^\s*h[1-6]\.\s+/i.test(l)) ? /^\s*h[1-6]\.\s+(.*)$/i : /^\s*#{1,6}\s+(.*?)\s*$/;
  const out = [{ name: '', lines: [] }];
  lines.forEach((l, i) => {
    const m = head.exec(l);
    if (m) out.push({ name: m[1].replace(/[*_]/g, '').trim(), lines: [] });
    else out.at(-1).lines.push({ n: i + 1, text: l });
  });
  return out;
}

// <text> with <lines> added after the last filled line of the first section <named> matches, else
// under a new <heading> before the first section <before> matches, else at the text's end.
export function withSectionLines(text, lines, { named, heading, before = null }) {
  const body = String(text ?? '').split('\n');
  if (!lines.length) return body.join('\n');
  const secs = sections(text);
  // Each section after the first opens with its heading line: section i's heading is line headingOf(i).
  const headingOf = (i) => secs.slice(0, i).reduce((sum, s) => sum + s.lines.length, 0) + i - 1;
  const at = secs.findIndex((s, i) => i > 0 && named.test(s.name));
  if (at > 0) {
    const filled = secs[at].lines.filter((l) => l.text.trim()).pop();
    body.splice(filled ? filled.n : headingOf(at) + 1, 0, ...lines);
    return body.join('\n');
  }
  const next = before ? secs.findIndex((s, i) => i > 0 && before.test(s.name)) : -1;
  if (next > 0) { body.splice(headingOf(next), 0, heading, ...lines, ''); return body.join('\n'); }
  while (body.length && !body.at(-1).trim()) body.pop();
  body.push('', heading, ...lines);
  return body.join('\n');
}

// The ticket's Design section, up to the next heading. Null when there is none.
export function designSection(text) {
  const s = sections(text).find((x) => /^design\b/i.test(x.name));
  return s ? s.lines.map((l) => l.text).join('\n') : null;
}

// A Figma URL: what designFact reports as `figma`, and what ticket lint takes as a design link.
export const FIGMA_URL = /https?:\/\/(?:[a-z0-9-]+\.)*figma\.com\//i;

export function claudeDesignLinks(section) {
  const out = [];
  for (const m of String(section ?? '').matchAll(/https?:\/\/(?:[a-z0-9-]+\.)*claude\.ai\/[^\s|\])>"'}]+/gi)) {
    const u = m[0].replace(/[.,;:!]+$/, '');
    if (!out.some((x) => canonicalUrl(x) === canonicalUrl(u))) out.push(u);
  }
  return out;
}

// A claude.ai link that names an artifact (a Claude Design project, or a published page such as a spec
// or notes), not a chat or settings page, which holds nothing to save.
const ARTIFACT_PATH = /^\/(?:design|artifacts?|public\/artifacts)\//i;

// The claude.ai artifacts a ticket's description links outside its Design section (a spec, notes). A
// worker cannot read one, so each needs a copy in the repo as a design does. What Out of
// scope links is not the ticket's to read, and a link the Design section also names is a design.
export function linkedArtifacts(text) {
  const design = claudeDesignLinks(designSection(text)).map(canonicalUrl);
  const out = [];
  for (const s of sections(text).filter((x) => !/^(?:design|out of scope)\b/i.test(x.name))) {
    for (const u of claudeDesignLinks(s.lines.map((l) => l.text).join('\n'))) {
      let path = '';
      try { path = new URL(u).pathname; } catch { /* not a URL */ }
      if (ARTIFACT_PATH.test(path) && !design.includes(canonicalUrl(u)) && !out.some((x) => canonicalUrl(x) === canonicalUrl(u))) out.push(u);
    }
  }
  return out;
}

// The snapshot folder under <state>/designs/ that holds this artifact, or null. /desk-admit snapshots
// an artifact when it admits the ticket, and autopilot before triage; the worker saves it on its
// branch. A named batch's state (<repo state>/batches/<name>) also reads the repo's own, where
// /desk-admit saves.
export const snapshotOf = (state, url) => snapshotsOf(state, url)[0] ?? null;

// Every snapshot of the artifact at `url`, in the order snapshotOf takes the first.
export function snapshotsOf(state, url) {
  return [...new Set([state, E.repoStateOf(state)])].map((s) => join(s, 'designs')).filter((base) => existsSync(base))
    .flatMap((base) => readdirSync(base).filter((x) => canonicalUrl(readJson(join(base, x, 'source.json'))?.url) === canonicalUrl(url)).map((x) => join(base, x)));
}

// What a design's files say it is: a canvas (canvas.json), a deck (deck.json), else a page (HTML
// only), else null.
export function kindOfFiles(paths) {
  const names = paths.map((p) => basename(p));
  if (names.includes('canvas.json')) return 'canvas';
  if (names.includes('deck.json')) return 'deck';
  return names.some((n) => /\.html?$/i.test(n)) ? 'page' : null;
}

// A snapshot or saved folder's kind: as its source.json records it, else from its files.
export function kindAt(dir) {
  const k = readJson(join(dir, 'source.json'))?.kind;
  if (k) return k;
  try { return kindOfFiles(walkFiles(dir)); } catch { return null; }
}

// Every saved canvas under <dir> as committed at <ref>: [{path, url, version}].
export function savedAt(root, dir, ref) {
  const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 });
  return git('ls-tree', '-r', '--name-only', ref, '--', `${dir}/`).split('\n')
    .filter((f) => f.slice(dir.length + 1).split('/').length === 2 && f.endsWith('/source.json'))
    .map((f) => { let s = null; try { s = JSON.parse(git('show', `${ref}:${f}`)); } catch { /* unreadable */ } return { path: `${dirname(f)}/`, url: s?.url, version: s?.version }; })
    .filter((c) => c.url);
}

// Whether <ref> tracks any file under folder <path> of the repo at <root>; false where <ref> does not
// resolve.
export function tracksOn(root, ref, path) {
  try { return !!execFileSync('git', ['-C', root, 'ls-tree', '-r', '--name-only', ref, '--', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return false; }
}

// The files <ref> tracks under <folder> (repo-relative), each relative to that folder in git's / form,
// sorted. [] where it tracks none or <ref> does not resolve.
export function trackedIn(root, ref, folder) {
  const rel = folder.split(sep).join('/').replace(/\/+$/, '');
  try {
    return execFileSync('git', ['-C', root, 'ls-tree', '-r', '-z', '--name-only', '--full-tree', ref, '--', `${rel}/`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\0').filter((p) => p.startsWith(`${rel}/`)).map((p) => p.slice(rel.length + 1)).sort();
  } catch { return []; }
}

// The base a batch's workers branch from, as origin has it where fetched: origin/<base>, else <base>.
export function baseRef(root) {
  const base = E.batchBase() ?? E.defaultBranch();
  try { execFileSync('git', ['-C', root, 'rev-parse', '--verify', '--quiet', `origin/${base}`], { stdio: 'ignore' }); return `origin/${base}`; } catch { return base; }
}

// ---- the design ref store (refs/desk/designs/<FOLDER> on origin) ----------------------------------

// Designs live on refs no ordinary clone or fetch downloads, one ref per saved folder, one commit per
// save. A worktree unpacks them into the design directory, which git ignores.
export const DESIGN_REFS = 'refs/desk/designs/';
// The trailer on a design commit migrate made from a copy with no source.json, which cannot show its
// design is done: a ref whose history holds one is `unrecorded` (designsOnRefs).
export const UNRECORDED_TRAILER = 'Desk-Unrecorded: yes';

export const NET_TIMEOUT = 60_000;
export const gitRaw = (root, args, { env, input, encoding = 'utf8', timeout } = {}) => execFileSync('git', ['-C', root, ...args], {
  encoding, input: input == null ? undefined : Buffer.from(input), timeout, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 1 << 30, env: env ? { ...process.env, ...env } : process.env,
});
export const gitOut = (root, args, o) => gitRaw(root, args, o).trim();
// git's reason: a remote's own message (a hook's refusal) where there is one, else git's last line.
export const gitErr = (e) => {
  const all = String(e?.stderr || e?.message || e).trim().split('\n');
  const remote = all.filter((l) => l.startsWith('remote: ')).map((l) => l.slice(8).trim()).filter(Boolean);
  return remote.length ? remote.join('; ') : all.pop();
};
export const withTempIndex = (fn) => {
  const tmp = mkdtempSync(join(tmpdir(), 'desk-design-index-'));
  try { return fn({ GIT_INDEX_FILE: join(tmp, 'index') }); } finally { rmSync(tmp, { recursive: true, force: true }); }
};

// The files of a saved folder the keep rule keeps (collect's, for a snapshot): every file but the
// renders, which it returns as `dropped`. source.json and the README are kept as they are. The
// render records the renderer writes beside the renders (screens/screens.json, screens/.gitignore)
// go with them, as save treats them: kept, they would list images the ref does not hold and make a
// rendered copy read as a save not yet published. Finder's .DS_Store is not a file of the design and
// is left off too. Every file left off is in `dropped`, so publish prints it.
export function keptFiles(folder) {
  const all = walkFiles(folder);
  const files = new Set(all.filter((f) => f === 'source.json' || f === 'README.md'));
  const dropped = [...keepRest(folder, all, files, {}), ...all.filter((f) => basename(f) === '.DS_Store')].sort();
  return { files: [...files].sort(), dropped };
}

// The tree of <folder>'s files the keep rule keeps, written into <root>'s object store byte for
// byte: no line-ending or attribute filter, and nothing left out for being git-ignored, as the design
// directory is. {tree, dropped}; `tree` is null when the rule keeps nothing.
export function treeOf(root, folder, skip = new Set()) {
  const kept = keptFiles(folder);
  const files = kept.files.filter((f) => !skip.has(f.split(sep).join('/')));
  const { dropped } = kept;
  if (!files.length) return { tree: null, dropped };
  const shas = gitOut(root, ['hash-object', '-w', '--no-filters', '--stdin-paths'], { input: `${files.map((f) => join(folder, f)).join('\n')}\n` }).split('\n');
  const lines = files.map((f, i) => `${statSync(join(folder, f)).mode & 0o111 ? '100755' : '100644'} ${shas[i]}\t${f.split(sep).join('/')}`);
  const tree = withTempIndex((env) => {
    gitRaw(root, ['update-index', '--add', '--index-info'], { env, input: `${lines.join('\n')}\n` });
    return gitOut(root, ['write-tree'], { env });
  });
  return { tree, dropped };
}

// The tree at <rev> with the paths in <skip> left out (its own tree where <skip> is empty).
export function treeWithout(root, rev, skip) {
  if (!skip.size) return gitOut(root, ['rev-parse', `${rev}^{tree}`]);
  return withTempIndex((env) => {
    gitRaw(root, ['read-tree', rev], { env });
    gitRaw(root, ['update-index', '--force-remove', '-z', '--stdin'], { env, input: `${[...skip].join('\0')}\0` });
    return gitOut(root, ['write-tree'], { env });
  });
}

// Writes the tree at <rev> into <dest> byte for byte, replacing whatever was there, but for the paths
// in <keep> (relative to <dest>, in git's / form): each is neither written nor removed.
export function unpackTree(root, rev, dest, keep = new Set()) {
  const entries = gitRaw(root, ['ls-tree', '-r', '-z', rev]).split('\0').filter(Boolean).map((l) => {
    const [head, path] = l.split('\t'); const [mode, type, sha] = head.split(' ');
    return { mode, type, sha, path };
  }).filter((e) => e.type === 'blob' && !keep.has(e.path));
  // Every blob is read and checked before <dest> is touched: a blob this clone lacks and cannot fetch
  // (a --filter=blob:none clone offline) leaves whatever was there as it was.
  let out;
  try { out = entries.length ? gitRaw(root, ['cat-file', '--batch'], { input: `${entries.map((e) => e.sha).join('\n')}\n`, encoding: 'buffer' }) : Buffer.alloc(0); }
  catch (e) { fail(`could not read ${rev}'s files (${gitErr(e)}), so ${dest} was left as it was`, 3); }
  const files = [];
  let at = 0;
  for (const e of entries) {
    const nl = out.indexOf(0x0a, at);
    const [sha, type, sz] = (nl < 0 ? '' : out.subarray(at, nl).toString()).split(' ');
    const size = Number(sz);
    if (sha !== e.sha || type !== 'blob' || !Number.isInteger(size) || size < 0 || nl + 1 + size > out.length) {
      fail(`could not read ${e.path} at ${rev} (${type === 'missing' ? 'its blob is not in this clone' : 'unreadable'}), so ${dest} was left as it was`, 3);
    }
    const p = normalize(join(dest, e.path));
    if (!p.startsWith(dest + sep)) fail(`refusing to unpack ${e.path}: it leaves ${dest}`);
    files.push({ p, mode: e.mode, body: out.subarray(nl + 1, nl + 1 + size) });
    at = nl + 1 + size + 1;
  }
  if (!keep.size) rmSync(dest, { recursive: true, force: true });
  else if (existsSync(dest)) for (const f of walkFiles(dest)) if (!keep.has(f.split(sep).join('/'))) rmSync(join(dest, f), { force: true });
  mkdirSync(dest, { recursive: true });
  for (const f of files) {
    mkdirSync(dirname(f.p), { recursive: true });
    writeFileSync(f.p, f.body);
    if (f.mode === '100755') chmodSync(f.p, 0o755);
  }
  return entries.length;
}

// The JSON git holds at <spec> (`<rev>:<path>`), or null where it is missing or not JSON.
export const gitJson = (root, spec) => { try { return JSON.parse(gitRaw(root, ['show', spec])); } catch { return null; } };
// The source.json a ref's tree holds, or null.
const sourceAt = (root, rev) => gitJson(root, `${rev}:source.json`);
const hasRemote = (root, remote) => { try { gitRaw(root, ['remote', 'get-url', remote]); return true; } catch { return false; } };

// Brings origin's design refs into this clone's refs/desk/designs/*, pruning any origin deleted.
// Only the design refs are fetched: never a branch. {ok, remote: false when there is no <remote>, error}.
export function fetchDesignRefs(root, { remote = 'origin' } = {}) {
  if (!hasRemote(root, remote)) return { ok: false, remote: false, error: `no ${remote} remote` };
  try { gitRaw(root, ['fetch', '-q', '--prune', '--no-tags', remote, `+${DESIGN_REFS}*:${DESIGN_REFS}*`], { timeout: NET_TIMEOUT }); return { ok: true, remote: true, error: null }; }
  catch (e) { return { ok: false, remote: true, error: gitErr(e) }; }
}

// The designs this clone holds on refs/desk/designs/*: [{name, ref, sha, path, url, version, tickets,
// unrecorded}], `path` where it unpacks under <dir>, `sha` the ref's commit, `tickets` the keys its
// source.json lists and `unrecorded` whether its history holds a copy migrate published with no
// source.json (UNRECORDED_TRAILER), or could not be read. Only those with a source.json URL, unless
// `any` (a folder migrate published with no source.json is on a ref too).
export function designsOnRefs(root, dir, { any = false } = {}) {
  let refs = [];
  try { refs = gitOut(root, ['for-each-ref', '--format=%(refname) %(objectname)', DESIGN_REFS]).split('\n').filter(Boolean); } catch { return []; }
  const unrecordedAt = (sha) => {
    try { return !!gitOut(root, ['log', '-1', '--format=%H', '-F', `--grep=${UNRECORDED_TRAILER}`, sha]); } catch { return true; }
  };
  return refs.map((l) => {
    const [ref, sha] = l.split(' ');
    const name = ref.slice(DESIGN_REFS.length); const s = sourceAt(root, sha);
    const tickets = [...new Set((Array.isArray(s?.tickets) ? s.tickets : []).map((t) => (typeof t === 'string' ? t : t?.key)).filter(Boolean))];
    return { name, ref, sha, path: `${join(dir, name)}/`, url: s?.url, version: s?.version, tickets, unrecorded: unrecordedAt(sha) };
  }).filter((d) => (any || d.url) && safeId(d.name));
}

// What the readers check a ticket against: origin's design refs fetched first, then read from this
// clone. `offline` is true when origin could not be reached, so the readers fall back on what this
// machine holds (its refs as last fetched, and the snapshot) and say so.
export function publishedDesigns(root, dir) {
  const f = fetchDesignRefs(root);
  return { designs: designsOnRefs(root, dir), offline: !f.ok && f.remote, error: f.ok ? null : f.error };
}

// A ticket's text as written: a Jira description is wiki markup, where desk-jira's markdown conversion
// escapes `-` and `_` in a code span ({{…/p/1a2b\-3c4d}}); unescaped, the link and the repo path read
// as written.
export function plainText(text) {
  return String(text ?? '').replace(/\\([-_*+^~?#{}[\]|!])/g, '$1');
}

// The folder ticket <issue>'s design is saved under: its epic's key when it has one, else its own.
export function designFolderOf(issue) {
  const parent = issue.fields?.parent;
  return parent && isEpic(parent.fields?.issuetype) ? parent.key : issue.key;
}

// publishedDesigns for a reader of ticket <text>, or null when the ticket links no claude.ai artifact or
// the repo saves none, so a ticket with no design never reaches origin.
export function refsFor(text, root, dir) {
  if (!root || !dir) return null;
  const plain = plainText(text);
  return claudeDesignLinks(designSection(plain)).length || linkedArtifacts(plain).length ? publishedDesigns(root, dir) : null;
}

const offlineNote = (refs) => `design: could not fetch the design refs from origin (${refs.error}), so this read what this machine holds: the design refs as last fetched and the local snapshot`;

// Which of two source.json records is the newer: by version where both read as numbers or both as
// dates, else by when each was fetched. Above 0 when <a> is newer than <b>, below 0 when older, 0
// when they are the same version or cannot be told apart.
const ISO_DATE = /^\d{4}-\d{2}-\d{2}/;
export function compareVersions(a, b) {
  const x = String(a?.version ?? ''); const y = String(b?.version ?? '');
  if (x === y) return 0;
  const order = (p, q) => (Number.isNaN(p) || Number.isNaN(q) ? null : Math.sign(p - q));
  const num = (v) => (/^\d+(\.\d+)?$/.test(v) ? Number(v) : NaN);
  const date = (v) => (ISO_DATE.test(String(v ?? '')) ? Date.parse(v) : NaN);
  return order(num(x), num(y)) ?? order(date(x), date(y)) ?? order(date(a?.fetched_at), date(b?.fetched_at)) ?? 0;
}

// Keeps a design publish did not push in <state>/designs/: where it already is (<src> inside it, or a
// snapshot of the same version or a newer one), else copied to <state>/designs/<name>. Returns where.
function keepLocal(src, { state, name, meta }) {
  if (!state) fail(`no state directory to keep ${src} in: the design is only in ${src}`, 3);
  const designs = join(state, 'designs');
  const abs = resolve(src);
  if (abs.startsWith(designs + sep)) return abs;
  const snap = snapshotOf(state, meta.url);
  if (snap && compareVersions(readJson(join(snap, 'source.json')), meta) >= 0) return snap;
  const dest = join(designs, name);
  const held = readJson(join(dest, 'source.json'));
  if (held?.url && canonicalUrl(held.url) !== canonicalUrl(meta.url)) fail(`${dest} holds ${held.url}, so ${src} could not be kept there: the design is only in ${src}`, 3);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(designs, { recursive: true });
  cpSync(abs, dest, { recursive: true });
  return dest;
}

// Publishes a design to refs/desk/designs/<name> on <remote>: <src> is a snapshot, which is saved as
// save builds it (over the version before, so its record carries on), or a folder save already built
// under <root>/<dir>/, pushed as the keep rule leaves it (`dropped` lists the renders left off). The
// new commit's parent is the ref's last one, and no branch is ever pushed. Nothing is pushed when the
// ref already holds that tree, or holds a newer version (`older`, naming both) unless `force`.
// Nothing at all unless <visibility> says the repo is private (or internal): anyone can fetch a
// public repo's refs, so its new designs stay on this machine (`public`). A design not pushed, or whose
// push fails (exit 3), is kept in <state>/designs/<name>, copied there if it was not.
export function publish(src, { root, dir, ref, remote = 'origin', visibility, state, force = false, now }) {
  const meta = readJson(join(src, 'source.json'));
  if (!meta?.url) fail(`no design at ${src}: record it first (desk-design write, import or save)`);
  const home = join(root, dir);
  const abs = resolve(src);
  const saved = abs.startsWith(home + sep) ? relative(home, abs).split(sep) : null;
  if (saved && saved.length !== 1) fail(`${src} is inside ${dir}/ but is not a saved design folder: publish ${join(dir, saved[0])}`);
  let onBase = [];
  if (ref) { try { onBase = savedAt(root, dir, ref); } catch { /* a base that does not resolve tracks none */ } }
  const tracked = saved ? null : onBase.find((c) => canonicalUrl(c.url) === canonicalUrl(meta.url)) ?? null;
  const name = saved ? saved[0] : tracked ? basename(tracked.path.replace(/\/$/, '')) : (meta.dir ?? meta.tickets?.[0]?.key);
  if (!safeId(name)) fail(`not a folder name for a design: ${name}`);
  // A folder the base still tracks for another artifact would hide this design from every reader.
  const held = onBase.find((c) => c.path === `${join(dir, name)}/`);
  if (held && canonicalUrl(held.url) !== canonicalUrl(meta.url)) fail(`${held.path} on ${ref} holds ${held.url}: give this design another folder (--epic when it is saved)`);
  const keep = () => keepLocal(abs, { state, name, meta });
  // A failure to publish keeps the design on this machine first, so the worker parks with it safe.
  const failKept = (why) => { const kept = keep(); fail(`${why}: nothing was pushed, and the design is kept in ${kept}`, 3); };
  if (visibility === 'public') return { state: 'public', name, path: keep() };
  if (visibility !== 'private' && visibility !== 'internal' && visibility !== 'public') failKept('could not read whether the repo is private (gh signed out, or offline)');
  const refName = `${DESIGN_REFS}${name}`;
  let parent = null;
  try {
    parent = gitOut(root, ['ls-remote', remote, refName], { timeout: NET_TIMEOUT }).split(/\s/)[0] || null;
    if (parent) gitRaw(root, ['fetch', '-q', '--no-tags', remote, `+${refName}:${refName}`], { timeout: NET_TIMEOUT });
  } catch (e) { failKept(`could not reach ${remote} to publish ${name} (${gitErr(e)})`); }
  const prev = parent ? sourceAt(root, parent) : null;
  if (prev?.url && canonicalUrl(prev.url) !== canonicalUrl(meta.url)) fail(`${refName} already holds ${prev.url}: give this design another folder (--epic when it is saved)`);
  if (prev && !force && compareVersions(prev, meta) > 0) return { state: 'older', name, ref: refName, sha: parent, version: String(meta.version), newer: String(prev.version) };

  let tree; let version = meta.version; let remoteUrls = []; let dropped = [];
  // A folder committed before design refs lacks, in another checkout, the binaries its commit left
  // out: they are restored from the snapshot first, or nothing is published.
  if (saved) { restoreBinaries(abs, { state }); ({ tree, dropped } = treeOf(root, abs)); }
  else {
    const tmp = mkdtempSync(join(tmpdir(), 'desk-design-publish-'));
    try {
      if (parent) unpackTree(root, parent, join(tmp, dir, name));
      const r = save(abs, { root: tmp, dir, tickets: [], epic: name, ...(now ? { now } : {}) });
      version = r.source.version; remoteUrls = r.remote;
      const t = treeOf(root, join(tmp, dir, name));
      tree = t.tree; dropped = [...new Set([...(r.dropped ?? []), ...t.dropped])].sort();
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  }
  if (!tree) fail(`nothing to publish: the keep rule leaves no file in ${src}`);
  if (parent && gitOut(root, ['rev-parse', `${parent}^{tree}`]) === tree) {
    return { state: 'unchanged', name, ref: refName, sha: parent, parent: null, version, remote: remoteUrls, dropped };
  }
  const sha = gitOut(root, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', `design: ${name}, version ${version}\n\n${meta.url}`]);
  // --no-verify: a pre-push hook checks the code being pushed, and a design commit is not HEAD.
  try { gitRaw(root, ['push', '-q', '--no-verify', remote, `${sha}:${refName}`], { timeout: NET_TIMEOUT }); }
  catch (e) { failKept(`could not push ${refName} to ${remote} (${gitErr(e)})`); }
  gitRaw(root, ['update-ref', refName, sha]);
  return { state: 'published', name, ref: refName, sha, parent, version, remote: remoteUrls, dropped };
}

// Unpacks a published design from this clone's refs/desk/designs/<name> into <root>/<dir>/<name>/,
// byte for byte. A folder holding a design this branch tracks (its source.json tracked) is left alone:
// unpacking over it would change tracked files. One tracking only other files (a hand-written
// README.md) is unpacked around them: each is kept as the branch has it, the design's own copy left
// out, and named in `kept`. A folder holding files no version of the ref has (`local`), such as a save
// not yet published, is left alone too: only a copy of an earlier or the current version is replaced,
// its renders aside (the keep rule's, as publish leaves them off). The design directory goes into the
// clone's info/exclude, shared by every worktree, so what is unpacked stays out of `git status`
// whatever .gitignore says.
//
// With `shadow` (a worker's worktree, prepare's), a tracked design that differs from the ref's newest
// version is shadowing it: its tracked files are marked skip-worktree in this worktree's index alone,
// so neither git status nor a commit sees them change, and the ref is unpacked over them as over an
// untracked copy. The result then carries `shadowed`, the tracked copy's tree on HEAD, which names the
// mismatch. A tracked copy the same as the ref's newest version, one with a change in this worktree, or
// one beside a file the branch does not track (a save not yet published), is left as it is; the last two
// carry `differs`, what kept the ref from being read. In a folder
// tracking no source.json, only the files that would change the render (staleTracked) are marked and
// replaced; its other tracked files stay in `kept`. git still
// compares a marked file on disk with the index when a merge, rebase or checkout changes it, and refuses
// the change, so unshadowDesigns comes first.
export function unpackDesign(root, dir, name, { shadow = false } = {}) {
  if (!safeId(name)) fail(`not a folder name for a design: ${name}`);
  const refName = `${DESIGN_REFS}${name}`;
  try { gitRaw(root, ['rev-parse', '--verify', '--quiet', `${refName}^{commit}`]); } catch { fail(`no design ${name}: ${refName} is not published, or not fetched`, 4); }
  const rel = join(dir, name);
  const relGit = rel.split(sep).join('/');
  const dest = join(root, rel);
  const exclude = () => excludeFromGit(root, `/${dir.split(sep).join('/').replace(/\/+$/, '')}/`);
  // -v marks a skip-worktree file with an S.
  const listed = gitRaw(root, ['ls-files', '-z', '-v', '--full-name', '--', `${rel}/`]).split('\0').filter(Boolean).map((l) => ({ flag: l.slice(0, 1), path: l.slice(2) })) // cut-ok: git's one-letter tag before the path
    .filter((e) => e.path.startsWith(`${relGit}/`));
  let tracked = listed.map((e) => e.path.slice(relGit.length + 1));
  let shadowed = null;
  // Marked only once the ref is unpacked: a ref whose blobs cannot be read leaves the copy unmarked, so
  // the next setup tries again rather than taking the stale files for the ref's.
  const mark = (paths) => gitRaw(root, ['update-index', '-z', '--skip-worktree', '--stdin'], { input: `${paths.join('\0')}\0` });
  if (tracked.includes('source.json')) {
    const left = { state: 'tracked', path: `${rel}/`, ref: refName };
    if (!shadow) return left;
    const head = gitOut(root, ['rev-parse', `HEAD:${relGit}`]);
    // Marked by an earlier setup of this worktree: read as an untracked copy, below.
    if (!listed.some((e) => e.flag === 'S')) {
      if (existsSync(dest) && treeOf(root, dest).tree === gitOut(root, ['rev-parse', `${refName}^{tree}`])) return left;
      if (gitOut(root, ['status', '--porcelain', '--untracked-files=no', '--', `${rel}/`])) return { ...left, differs: 'tracked files changed in this worktree' };
      const mine = new Set(tracked);
      const beside = keptFiles(dest).files.filter((f) => !mine.has(f.split(sep).join('/')));
      if (beside.length) return { ...left, differs: `files the branch does not track (${beside.join(', ')})` };
      exclude();
      const files = unpackTree(root, refName, dest);
      mark(listed.map((e) => e.path));
      return { state: 'fetched', path: `${rel}/`, ref: refName, files, shadowed: head, version: sourceAt(root, refName)?.version ?? null };
    }
    shadowed = head;
    tracked = [];
  }
  const headTree = () => gitOut(root, ['rev-parse', `HEAD:${relGit}`]);
  // Files an earlier setup of this worktree marked are read as untracked: they hold the ref's copy.
  if (!shadowed && listed.some((e) => e.flag === 'S')) {
    shadowed = headTree();
    tracked = listed.filter((e) => e.flag !== 'S').map((e) => e.path.slice(relGit.length + 1));
  }
  const keep = new Set(tracked);
  const stale = shadow ? staleTracked(root, refName, relGit, tracked) : [];
  const kept = () => ({ ...(keep.size ? { kept: [...keep].sort() } : {}), ...(shadowed ? { shadowed } : {}) });
  if (existsSync(dest) && walkFiles(dest).some((f) => !keep.has(f.split(sep).join('/')))) {
    // Each version's tree without the tracked files, as the folder's is read without them.
    const versions = gitOut(root, ['log', '--format=%H', refName]).split('\n').filter(Boolean).map((c) => treeWithout(root, c, keep));
    const { tree } = treeOf(root, dest, keep);
    if (tree && !versions.includes(tree)) return { state: 'local', path: `${rel}/`, ref: refName };
    // Already the ref's newest version (a render's files are not part of the tree): left as it is, so
    // its render stays and a kept worktree is not rendered again.
    if (tree && tree === versions[0] && !stale.length) { exclude(); return { state: 'current', path: `${rel}/`, ref: refName, ...kept(), version: sourceAt(root, refName)?.version ?? null }; }
  }
  if (stale.length) {
    shadowed = headTree();
    for (const f of stale) keep.delete(f);
  }
  exclude();
  const files = unpackTree(root, refName, dest, keep);
  if (stale.length) mark(stale.map((f) => `${relGit}/${f}`));
  return { state: 'fetched', path: `${rel}/`, ref: refName, files, ...kept(), version: sourceAt(root, refName)?.version ?? null };
}

// Each path any version of design ref <refName> holds, with every blob it has held there.
function refBlobs(root, refName) {
  const blobs = new Map();
  for (const c of gitOut(root, ['log', '--format=%H', refName]).split('\n').filter(Boolean)) {
    for (const [path, sha] of blobsAt(root, c)) {
      if (!blobs.has(path)) blobs.set(path, new Set());
      blobs.get(path).add(sha);
    }
  }
  return blobs;
}

// Of the files <tracked> (relative to design folder <relGit>, which tracks no source.json), those that
// would make a render differ from the ref: one at a path a version of the ref holds, or one a render
// finds boards by (a canvas.json, deck.json or HTML page), that is not as the newest version has it. A
// README.md is never one: a render does not read it. None where any of them has a change in this worktree.
function staleTracked(root, refName, relGit, tracked) {
  if (!tracked.length) return [];
  const mine = new Map(gitRaw(root, ['ls-files', '-s', '-z', '--full-name', '--', `${relGit}/`]).split('\0').filter(Boolean)
    .map((l) => { const [head, path] = l.split('\t'); return [path.slice(relGit.length + 1), head.split(' ')[1]]; }));
  const stale = staleAgainst(root, refName, mine, tracked);
  const changed = new Set(gitRaw(root, ['diff', '--name-only', '--no-renames', '-z', 'HEAD', '--', `${relGit}/`]).split('\0'));
  return stale.some((f) => changed.has(`${relGit}/${f}`)) ? [] : stale;
}

// The same by blob alone: `mine` is what each file holds, path -> blob, in a worktree's index or on a branch.
function staleAgainst(root, refName, mine, tracked = [...mine.keys()]) {
  const newest = blobsAt(root, refName), held = refBlobs(root, refName);
  return tracked.filter((f) => f !== 'README.md' && (held.has(f) || kindOfFiles([f])) && mine.get(f) !== newest.get(f));
}
// The files of the tree at <rev>, path -> blob.
const blobsAt = (root, rev) => new Map(gitRaw(root, ['ls-tree', '-r', '-z', rev]).split('\0').filter(Boolean).flatMap((l) => { const [head, path] = l.split('\t'), [, type, sha] = head.split(' '); return type === 'blob' ? [[path, sha]] : []; }));

// Of the design folder whose tree is <tree>, as a branch tracks it, the files that hide design ref <refName>'s
// newest version from a reader of that branch, as unpackDesign's shadow judges a worktree's: every file where
// it tracks a source.json, else those staleAgainst finds. `unheld`: those of them at a path no version of the
// ref has. -> { files, unheld }, or null where nothing is hidden.
export function shadowingFiles(root, refName, tree) {
  const mine = blobsAt(root, tree);
  let files;
  if (mine.has('source.json')) {
    const tmp = mkdtempSync(join(tmpdir(), 'desk-design-shadow-'));
    try {
      const at = join(tmp, 'copy');
      unpackTree(root, tree, at);
      files = treeOf(root, at).tree === gitOut(root, ['rev-parse', `${refName}^{tree}`]) ? [] : [...mine.keys()];
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  } else files = staleAgainst(root, refName, mine);
  if (!files.length) return null;
  const held = refBlobs(root, refName);
  return { files, unheld: files.filter((f) => !held.has(f)) };
}

// Undoes unpackDesign's shadow in this worktree: each file under <dir> marked skip-worktree is unmarked
// and restored as the index has it, so a merge, rebase or checkout that changes it goes ahead. The
// ref's other files beside them, still byte for byte as one of the ref's versions has them, go too, so
// the folder is the branch's copy again and the next prepare or shadow shadows it afresh. Every version
// counts, not just the newest: the design refs are shared by every worktree of the clone, so the ref may
// have been republished since prepare unpacked the version on disk.
//
// A folder holding a design file that is neither the ref's (any version) nor as the index has it, whether
// marked or beside the marked ones, holds a save or an edit nothing else has: it is left whole, still
// marked, and named in `held`. Renders are not design files (keptFiles), so they never hold one.
// -> {restored: [path], held: [{path, files}]}, a held folder's `files` relative to it.
export function unshadowDesigns(root, dir) {
  const relGit = dir.split(sep).join('/').replace(/\/+$/, '');
  // -t -s: git's one-letter tag (S marks a skip-worktree file), the mode, the blob and the stage, then the path.
  const listed = gitRaw(root, ['ls-files', '-z', '-t', '-s', '--full-name', '--', `${dir}/`]).split('\0').filter(Boolean)
    .map((l) => { const [head, path] = l.split('\t'); const [flag, , sha] = head.split(' '); return { flag, sha, path }; })
    .filter((e) => e.path.startsWith(`${relGit}/`));
  const marked = listed.filter((e) => e.flag === 'S').map((e) => e.path);
  const index = new Map(listed.map((e) => [e.path, e]));
  const restored = []; const held = [];
  for (const name of new Set(marked.map((p) => p.slice(relGit.length + 1).split('/')[0]))) {
    const at = (f) => `${relGit}/${name}/${f}`;
    const abs = join(root, dir, name);
    let blobs = new Map();
    try { blobs = refBlobs(root, `${DESIGN_REFS}${name}`); } catch { /* no such ref in this clone: only the index can vouch for a file */ }
    // A tracked file the shadow left unmarked is git's to show, and is not touched here.
    const disk = (existsSync(abs) ? keptFiles(abs).files : []).map((f) => f.split(sep).join('/')).filter((f) => !index.has(at(f)) || index.get(at(f)).flag === 'S');
    const shas = disk.length ? gitOut(root, ['hash-object', '--no-filters', '--stdin-paths'], { input: `${disk.map((f) => join(abs, f)).join('\n')}\n` }).split('\n') : [];
    const own = disk.filter((f, i) => !blobs.get(f)?.has(shas[i]) && index.get(at(f))?.sha !== shas[i]);
    if (own.length) { held.push({ path: `${join(dir, name)}/`, files: own }); continue; }
    for (const f of disk) if (!index.has(at(f))) rmSync(join(abs, f));
    restored.push(...marked.filter((p) => p.startsWith(at(''))));
  }
  if (restored.length) {
    const input = `${restored.join('\0')}\0`;
    gitRaw(root, ['update-index', '-z', '--no-skip-worktree', '--stdin'], { input });
    gitRaw(root, ['checkout', '--pathspec-from-file=-', '--pathspec-file-nul'], { input });
  }
  return { restored, held };
}

// Whether the Design section says ticket <key> uses no board from the artifact at <url>: "no board for
// this ticket", "no board on this canvas for <key>", "this ticket uses no board". The phrase names the
// whole ticket, so "no board for the empty state" or "for this ticket's empty state" beside a named
// board is not one. With several links it must sit on a line whose only link is <url>: a note on a line
// linking two artifacts could be about either, so it clears neither, and a note about one artifact
// never clears another.
export function usesNoBoard(section, url, key) {
  const ticket = `(?:(?:this|the)\\s+ticket|${key ? key.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&') : '(?!)'})`;
  const qualifier = `(?:exists?|yet|(?:on|in|from)\\s+(?:this|the|that|its\\s+epic['’]s)\\s+(?:canvas|artifact|design))`;
  const re = new RegExp(`\\bno\\s+boards?\\s+(?:${qualifier}\\s+)*(?:for|in|specific\\s+to)\\s+${ticket}(?![\\w-]|['’]s\\b)|\\b${ticket}\\s+(?:uses|has|needs)\\s+no\\s+boards?\\b`, 'i');
  const text = String(section ?? '');
  const only = (l) => { const k = claudeDesignLinks(l); return k.length === 1 && canonicalUrl(k[0]) === canonicalUrl(url); };
  // Each kept line is tested alone: joined, a phrase could run across a line left out between them.
  return claudeDesignLinks(text).length > 1 ? text.split('\n').filter(only).some((l) => re.test(l)) : re.test(text);
}

// What a lane D worker can build from: {ref, canvases: [{url, saved, snapshot}], artifacts, figma}. A
// canvas is readable when it is published on a design ref (<refs>, from publishedDesigns), saved under
// <dir> on <ref> (the batch's base) or snapshotted under <state>; with no <dir> (the repo saves none)
// only a snapshot is. `saved` is the folder it is read from in a worktree. An artifact ticket <key>
// uses no board from (usesNoBoard) is left out: nothing in it needs reading. `artifacts` is the same
// for each claude.ai artifact the ticket links outside its Design section (linkedArtifacts).
export function designFact(text, { root, dir, ref, state, key, refs }) {
  const plain = plainText(text);
  const section = designSection(plain);
  const saved = dir ? [...(refs?.designs ?? []), ...savedAt(root, dir, ref)] : [];
  const readable = (url) => ({ url, saved: saved.find((c) => canonicalUrl(c.url) === canonicalUrl(url))?.path ?? null, snapshot: snapshotOf(state, url) });
  return {
    ref,
    canvases: claudeDesignLinks(section).filter((url) => !usesNoBoard(section, url, key)).map(readable),
    artifacts: linkedArtifacts(plain).map(readable),
    figma: FIGMA_URL.test(section ?? ''),
  };
}

// Where a worker reads each claude.ai artifact the ticket links, its Design section's and the rest:
// [{url, copy, ref}], `copy` the folder a design ref (<refs>, from publishedDesigns) unpacks to, with
// `ref` naming it, else the folder in this checkout, else the one committed on <ref>, else its
// snapshot under <state>, else null (no copy: nothing a worker can read).
export function copiesOf(text, { root, dir, ref, state, refs }) {
  const plain = plainText(text);
  let onRef = [];
  try { onRef = dir ? savedAt(root, dir, ref) : []; } catch { /* a ref that does not resolve holds none */ }
  const published = dir ? refs?.designs ?? [] : [];
  // A folder that already holds another artifact (tracked, or saved by hand) is not this design's copy.
  const free = (d) => { const u = readJson(join(root, d.path, 'source.json'))?.url; return !u || canonicalUrl(u) === canonicalUrl(d.url); };
  return [...claudeDesignLinks(designSection(plain)), ...linkedArtifacts(plain)].map((url) => {
    const pub = published.find((d) => canonicalUrl(d.url) === canonicalUrl(url) && free(d));
    const here = dir ? findSaved(root, dir, url)?.path ?? null : null;
    // The copy read when the ref cannot be unpacked (its blobs not in this clone, origin offline).
    const fallback = here ?? onRef.find((c) => canonicalUrl(c.url) === canonicalUrl(url))?.path ?? (state ? snapshotOf(state, url) : null);
    return pub ? { url, copy: pub.path, ref: pub.ref, fallback } : { url, copy: fallback, ref: null };
  });
}

// copiesOf, with each published design unpacked to its folder at the ref's version. A ref that cannot
// be unpacked is read from the copy copiesOf would otherwise pick, and <warn> says why; so is a folder
// holding a save not on the ref. With `shadow` (prepare's), a tracked copy that differs from the ref
// is overwritten with it (unpackDesign), and its copy carries `shadowed`.
export function readCopies(text, { root, dir, ref, state, refs, shadow = false, warn = (m) => console.error(m) }) {
  return copiesOf(text, { root, dir, ref, state, refs }).map((c) => {
    if (!c.ref) return c;
    let u;
    try { u = unpackDesign(root, dir, c.ref.slice(DESIGN_REFS.length), { shadow }); } catch (e) {
      warn(`design: could not unpack ${c.ref} (${e.message}), so this reads ${c.fallback ?? 'no other copy'}`);
      return { url: c.url, copy: c.fallback, ref: null };
    }
    if (u?.state === 'local') warn(`design: ${u.path} holds a save not on ${u.ref}, so this reads it as it is`);
    if (u?.differs) warn(`design: ${u.path} is not as ${u.ref} has it and holds ${u.differs}, so this reads it as it is, not the ref`);
    if (u?.kept?.length) warn(`design: ${u.path} tracks ${u.kept.join(', ')}, so ${u.ref}'s own ${u.kept.length === 1 ? 'copy of it was' : 'copies of them were'} not unpacked over ${u.kept.length === 1 ? 'it' : 'them'}`);
    return u?.shadowed ? { ...c, shadowed: u.shadowed } : c;
  });
}

// Findings for one ticket: {severity: 'blocking'|'advisory', message}. `issue` is desk-jira's
// --json issue, or {key, text} for a ticket file. A canvas is saved when it is committed under <dir>
// on <ref> (the batch's base), whatever the working tree holds. It belongs under the ticket's epic
// when it has one, else under the ticket itself. One with a snapshot under <state> is advisory: the
// worker saves it from there. A deck is saved and checked as a canvas is; a snapshot that is
// neither (a single page) says so, and is advisory too. With neither a saved copy nor a snapshot
// the link's kind is unknown, so it blocks, unless the section says the ticket uses no board from it
// (usesNoBoard): then nothing needs saving, and it is advisory.
export function checkTicket(issue, { root, dir, ref = baseRef(root), state, refs }) {
  const key = issue.key;
  const text = plainText(issue.text ?? issue.fields?.description);
  const folder = designFolderOf(issue);
  const section = designSection(text);
  const findings = [];
  const links = claudeDesignLinks(section);
  const others = linkedArtifacts(text);
  let onBase = [];
  // A base that does not resolve has nothing saved on it; the finding names the ref it read.
  if (links.length || others.length) { try { onBase = savedAt(root, dir, ref); } catch { /* no such ref */ } }
  // A published design counts as saved; a folder the base still tracks is found as before.
  onBase = [...(refs?.designs ?? []), ...onBase];
  if ((links.length || others.length) && refs?.offline) findings.push({ severity: 'advisory', message: offlineNote(refs) });
  for (const url of links) {
    const saved = onBase.find((c) => canonicalUrl(c.url) === canonicalUrl(url));
    if (!saved) {
      const message = `design: ${key}'s Design section links the Claude Design artifact ${url}, but no copy is saved under ${dir}/ on ${ref}: save it to ${join(dir, folder)}/, then publish it to its design ref (desk-design save, then desk-design publish)`;
      const snap = state ? snapshotOf(state, url) : null;
      const page = snap && kindAt(snap) === 'page';
      findings.push(!snap && usesNoBoard(section, url, key) ? { severity: 'advisory', message: `design: ${key}'s Design section links the Claude Design artifact ${url} but says the ticket uses no board from it, so nothing needs saving` }
        : !snap ? { severity: 'blocking', message }
        : page ? { severity: 'advisory', message: `${message}; it is snapshotted at ${snap}, a single page rather than a canvas or deck, so it does not block: the worker may save it from there` }
          : { severity: 'advisory', message: `${message}; it is snapshotted at ${snap}, so the worker saves it from there` });
    } else if (!section.includes(saved.path.replace(/\/$/, ''))) {
      findings.push({ severity: 'advisory', message: `design: ${key}'s Design section links ${url} but not its saved copy ${saved.path}: add the repo path beside the link` });
    }
  }
  // A spec or notes page linked elsewhere is saved as a page; with neither a copy nor a snapshot, a
  // session that can answer the platform's prompt to read it must read it before any worker starts.
  for (const url of others) {
    if (onBase.some((c) => canonicalUrl(c.url) === canonicalUrl(url))) continue;
    const message = `design: ${key} links the claude.ai artifact ${url} outside its Design section, but no copy is saved under ${dir}/ on ${ref}: read it once in an interactive session and save it to ${join(dir, folder)}/ (desk-design write, then save, then publish)`;
    const snap = state ? snapshotOf(state, url) : null;
    findings.push(snap ? { severity: 'advisory', message: `${message}; it is snapshotted at ${snap}, so the worker saves it from there` } : { severity: 'blocking', message });
  }
  return findings;
}

// A local worker's worktree <root>, made ready for ticket <issue> before the worker starts: each
// published design it links unpacked into <dir>/ (readCopies), and each design copy in the worktree
// rendered by <renderDir>(abs folder) -> {code, out}, once per board at its drawn width, unless its
// screens are already of that version. -> {fetched, rendered, warnings, park}: `park` is the question
// when a linked design has no copy anywhere, or a copy cannot be rendered (no browser is renderDir's
// exit 6), and the worker must not build from a guess. A Design-section link the ticket uses no board
// from (usesNoBoard) needs no copy and is not rendered. A tracked copy that differs from its design ref
// is overwritten with the ref in this worktree alone (readCopies's shadow), so the worker renders the
// ref; each is in `shadowed` as {path, ref, sha, tree}, `tree` the tracked copy's on HEAD.
export function prepare(issue, { root, dir, ref, state, refs, renderDir }) {
  const key = issue.key;
  const text = plainText(issue.text ?? issue.fields?.description);
  const section = designSection(text);
  const inSection = new Set(claudeDesignLinks(section).map(canonicalUrl));
  const warnings = [];
  const unused = (url) => inSection.has(canonicalUrl(url)) && usesNoBoard(section, url, key);
  const copies = readCopies(text, { root, dir, ref, state, refs, shadow: true, warn: (m) => warnings.push(m) }).filter((c) => !unused(c.url));
  const shadowed = [...new Map(copies.filter((c) => c.shadowed).map((c) => [c.copy, { path: c.copy, ref: c.ref, sha: gitOut(root, ['rev-parse', c.ref]), tree: c.shadowed }])).values()];
  const out = { fetched: copies.filter((c) => c.ref).map((c) => `${c.copy} from ${c.ref}`), rendered: [], warnings, shadowed, park: null };
  const missing = copies.filter((c) => !c.copy);
  if (missing.length) {
    const looked = `${DESIGN_REFS}${designFolderOf(issue)}`;
    const why = [refs?.error ? `fetching the design refs failed: ${refs.error}` : null, ...warnings].filter(Boolean).join('; ') || `origin's design refs hold no copy of it (${refs ? 'fetched' : 'not read'})`;
    out.park = `design not found, so no worker was spawned to build ${key} from a guess: it links ${missing.map((c) => c.url).join(', ')}, which is on no design ref (looked for ${looked}), in no copy tracked on ${ref} and in no snapshot on this computer; ${why}. Publish it (desk-design publish) or snapshot it (/desk-admit ${key}), then requeue ${key}`;
    return out;
  }
  const seen = new Set();
  for (const c of copies) {
    const abs = !c.copy || isAbsolute(c.copy) ? null : join(root, c.copy);
    if (!abs || seen.has(abs) || !['canvas', 'page'].includes(kindAt(abs))) continue;
    seen.add(abs);
    const version = readJson(join(abs, 'source.json'))?.version;
    if (version != null && String(renderedScreens(abs)?.version) === String(version)) continue;
    const r = renderDir(abs);
    if (r.code === 0) { out.rendered.push(c.copy); continue; }
    const said = String(r.out ?? '').trim().split('\n').filter(Boolean).pop()?.replace(/^desk-design: /, '').replace(/; until then park.*$/, '') ?? `exit ${r.code}`;
    // Any render failure parks: the worker would otherwise start with no render of a board to build to.
    out.park = `design not rendered, so no worker was spawned to build ${key} from a guess: ${r.code === 6 ? said : `${c.copy} did not render (${said})`}. Its Claude Design link is ${c.url}. ${r.code === 6 ? 'Once a browser is installed' : 'Once it renders (desk-design render)'}, requeue ${key}`;
    return out;
  }
  return out;
}

// Renders saved design <abs> once per board at its drawn width (render with no --widths), waiting for
// the machine's browser lock as a worker's render does: prepare's renderDir. <lock> is with-lock.sh.
export function renderUnderLock(abs, { lock = join(dirname(fileURLToPath(import.meta.url)), 'with-lock.sh') } = {}) {
  const r = spawnSync(lock, ['browser', process.execPath, fileURLToPath(import.meta.url), 'render', abs], { encoding: 'utf8' });
  return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? r.error.message : ''}` };
}

function loadIssue(arg, keyOpt) {
  if (existsSync(arg) && statSync(arg).isFile()) {
    const raw = readFileSync(arg, 'utf8');
    let j = null; try { j = JSON.parse(raw); } catch { /* a ticket file */ }
    if (j?.fields) return j;
    return { key: keyOpt ?? basename(arg).replace(/\.[^.]*$/, ''), text: raw };
  }
  if (!safeId(arg)) fail(`not a ticket key or file: ${arg}`);
  // A work id, issue-<n> or slug has no tracker: its text is the ticket file the session wrote.
  const kind = E.ticketKind(arg);
  if (kind.ok && kind.kind !== 'tracker') {
    const file = join(E.stateDir(), 'tickets', `${arg}.md`);
    if (!existsSync(file)) fail(`${arg} is not a tracker key and has no ticket file at ${file}: write it first`);
    return { key: arg, text: readFileSync(file, 'utf8') };
  }
  let out;
  try { out = execFileSync('desk-jira', ['get', arg, '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (e) { fail(`desk-jira get ${arg} failed: ${String(e.stderr ?? e.message).trim()}`, 2); }
  return JSON.parse(out);
}

// ---- estimate (uploads a saved canvas's PR needs, at grooming) ---------------------------------

// The pace desk uploads PR images at, machine-wide.
export const UPLOAD_PACE = Object.freeze({ perMinute: 6, perHour: 300 });

// Config §5 Themes: the theme names every screen is captured in. Unset or `none` is one look.
export function themes() {
  let v;
  try { v = E.configValues('themes'); } catch (e) { if (e instanceof E.DeskConfigError) throw e; v = null; }
  return !v || E.isNone(v) ? [] : [...new Set(v.map((x) => String(x).trim()).filter(Boolean))];
}

// One stitched image per board and theme: the uploads a ticket's PR needs and the minutes they take
// at UPLOAD_PACE (whichever of the minute and hour caps is slower). With `key`, the boards are that
// ticket's (every board when it names none, or when source.json does not list it yet: `unlisted`).
// Boards are counted as the stitch groups them: by the file name compare gives each (screenNames),
// read with stitch-boards.mjs's parseCapture, so a board drawn as another's dark theme ("Order
// summary dark") counts as that board, and its theme counts toward the themes.
export function uploadEstimate(source, { key = null, themeCount = 1 } = {}) {
  const all = source?.boards ?? [];
  let files = screenNames(all);
  const t = key ? (source?.tickets ?? []).find((x) => x.key === key) : null;
  if (t?.boards?.length) {
    // As compare keeps them: every board whose title the ticket names, so two boards sharing a title
    // ("Checkout", captured as checkout and checkout-2) both count. A title no board has counts once.
    const named = new Set(t.boards);
    const missing = [...named].filter((n) => !all.some((b) => b.name === n));
    files = [...files.filter((_, i) => named.has(all[i].name)), ...screenNames(missing.map((name) => ({ name })))];
  }
  const parsed = files.map((f) => parseCapture(`canvas-${f}-1.png`));
  const bases = new Set(parsed.map((p) => p.screen));
  const drawn = new Set(parsed.map((p) => p.theme));
  const themesN = Math.max(1, themeCount, drawn.size);
  const uploads = bases.size * themesN;
  const minutes = Math.max(uploads / UPLOAD_PACE.perMinute, (uploads / UPLOAD_PACE.perHour) * 60);
  return { boards: bases.size, themes: themesN, uploads, minutes, over: minutes > 60, boardsPerHour: Math.floor(UPLOAD_PACE.perHour / themesN), unlisted: !!key && !t };
}

const duration = (m) => {
  const whole = Math.ceil(m);
  if (whole < 60) return `${whole} minute${whole === 1 ? '' : 's'}`;
  const h = Math.floor(whole / 60); const r = whole % 60;
  return `${h} hour${h === 1 ? '' : 's'}${r ? ` ${r} minute${r === 1 ? '' : 's'}` : ''}`;
};

// The groom's lines for one estimate: the count and time, then a flag when it is over an hour.
export function estimateLines(e, { key = null } = {}) {
  if (!e.boards) return ['uploads: none: this canvas has no boards to stitch (a deck or a single page)'];
  const out = [`uploads: ${e.uploads} (${e.boards} board${e.boards === 1 ? '' : 's'} × ${e.themes} theme${e.themes === 1 ? '' : 's'}), about ${duration(e.minutes)} at ${UPLOAD_PACE.perMinute} a minute and ${UPLOAD_PACE.perHour} an hour`];
  if (e.unlisted) out.push(`note: ${key} is not among the tickets source.json lists yet, so every board is counted`);
  if (e.over) out.push(`flag: over an hour to upload: split ${key ?? 'the ticket'} by board, at most ${e.boardsPerHour} board${e.boardsPerHour === 1 ? '' : 's'} per ticket`);
  return out;
}

// ---- attach (a ticket's board screens on its Jira ticket) ------------------------------------

// A screen's name on the ticket: the saved folder, then its board and width. A later attach of the
// same folder replaces only names under its own prefix, so another folder's screens on the ticket
// stay. `@` cannot occur in a folder name (SAFE_ID), so one folder's prefix never matches another's.
const attachPrefix = (folder) => `design-${folder}@`;
export const attachName = (folder, s) => `${attachPrefix(folder)}${s.screen}@${s.width}.png`;
export const attachedBy = (folder, name) => name.startsWith(attachPrefix(folder)) && /@\d+\.png$/.test(name);

// A screen render recorded, checked before it is sent: a regular PNG file inside the folder's own
// screens/ (no symlink out of it), with a plain board name and a whole width, so a hand-edited
// screens.json cannot send another file.
function screenFile(dir, s) {
  const p = normalize(join(dir, s.file ?? ''));
  const bad = () => fail(`not a rendered screen of ${dir}: ${JSON.stringify(s.file)}: render the canvas again (desk-design render)`);
  if (!p.startsWith(join(dir, SCREENS) + sep) || extname(p) !== '.png' || !/^[a-z0-9][a-z0-9-]*$/.test(String(s.screen)) || !Number.isInteger(s.width)) bad();
  if (!existsSync(p)) fail(`missing: ${s.file}: render the canvas again (desk-design render)`);
  if (lstatSync(p).isSymbolicLink() || !realpathSync(p).startsWith(join(realpathSync(dir), SCREENS) + sep)) bad();
  return p;
}

// One image per board of the ticket (every board when it names none): the one at the width the
// board was drawn for, or its widest where render recorded no drawn width. Keyed on the screen
// slug, unique per board, not the board's name: two boards may share a name ("Home" at 390 and at
// 1280 are `home` and `home-2`), and the ticket names both by that name. `screens` is what render
// wrote (screens.json); a render of another version counts as none.
export function ticketScreens(source, key, screens) {
  const t = (source.tickets ?? []).find((x) => x.key === key);
  if (!t) fail(`${key} is not a ticket of this saved design (it holds ${(source.tickets ?? []).map((x) => x.key).join(', ') || 'none'})`);
  const current = screens && String(screens.version) === String(source.version) ? screens.images ?? [] : [];
  const images = current.filter((s) => !t.boards?.length || t.boards.includes(s.board));
  const byScreen = new Map();
  for (const s of images) {
    const had = byScreen.get(s.screen);
    if (!had || (s.drawn && !had.drawn) || (s.drawn === had.drawn && s.width > had.width)) byScreen.set(s.screen, s);
  }
  return [...byScreen.values()];
}

// Attaches the ticket's screens to its Jira ticket, then removes those an earlier attach put there.
// `perm` is config §3 jira-edit: anything but yes attaches nothing. `jira(args)` runs desk-jira and
// returns its stdout.
export function attachScreens(dir, { key, perm, jira }) {
  const source = readJson(join(dir, 'source.json'));
  if (!source) fail(`no source.json in ${dir}: save the canvas first (desk-design save)`);
  if (perm !== 'yes') return { state: 'refused', perm };
  const folder = basename(resolve(dir));
  if (!safeId(folder)) fail(`not a folder name for a design: ${folder}`);
  const shots = ticketScreens(source, key, renderedScreens(dir));
  if (!shots.length) return { state: 'none' };
  // Read once every screen has passed its check (sendScreens checks before it sends), so a bad
  // screen refuses with nothing asked of Jira.
  let earlier = [];
  const attached = sendScreens(folder, dir, shots, (files) => {
    earlier = (JSON.parse(jira(['get', key, '--json'])).fields?.attachment ?? []).filter((a) => attachedBy(folder, a.filename));
    jira(['attach', key, ...files]);
  });
  for (const a of earlier) jira(['rest', 'DELETE', `api/3/attachment/${a.id}`]);
  return { state: 'attached', attached, replaced: earlier.map((a) => a.filename) };
}

// Hands <shots> of the design in <dir> to send(files), each checked (screenFile) and staged under the
// name the ticket shows in a temp dir desk-jira sends from. -> the names sent
export function sendScreens(folder, dir, shots, send) {
  const sources = shots.map((s) => screenFile(dir, s));
  const stage = mkdtempSync(join(tmpdir(), 'desk-design-attach-'));
  try {
    const files = shots.map((s, i) => { const p = join(stage, attachName(folder, s)); copyFileSync(sources[i], p); return p; });
    send(files);
    return shots.map((s) => attachName(folder, s));
  } finally { rmSync(stage, { recursive: true, force: true }); }
}

// The --shared a command was given: yes, no or unknown, or undefined when left out.
function sharedOpt(rest) {
  const shared = opt(rest, '--shared');
  if (shared !== undefined && !['yes', 'no', 'unknown'].includes(shared)) fail(`--shared is yes, no or unknown, not ${shared}`);
  return shared;
}

// What save says about who can open the artifact, from the sharing setting the skill read.
export function sharingLine(shared, url) {
  if (shared === 'no') return `unshared: ${url} is not shared with your organisation, so another developer cannot open it: open it on claude.ai, choose Share, and give your organisation access`;
  if (shared === 'unknown') return `check: could not tell whether ${url} is shared with your organisation: open it on claude.ai, choose Share, and confirm your organisation has access`;
  return null;
}

// ---- the command line ------------------------------------------------------------------------

// Playwright's Chromium for render and compare; exit 6 when no Playwright is installed.
async function playwrightChromium() {
  const { findPlaywright, importPlaywright } = await import('./find-playwright.mjs');
  const found = findPlaywright();
  if (!found.entry) fail(`playwright not found (tried: ${found.tried.join(', ')}): re-run desk-skills' ./install.sh, which installs desk's own`, 6);
  return (await importPlaywright(found)).chromium;
}

// What each subcommand runs, given its first argument and the rest.
export const SUBCOMMANDS = {
    write(target, rest) {
      if (!target) fail('usage: desk-design write <dir> --url <u> --version <v> --key <K> [--boards <a,b>]');
      const args = ticketsFromArgs(rest);
      const url = opt(rest, '--url'); const version = opt(rest, '--version');
      if (!url || !version || !args.length) fail('write needs --url, --version and at least one --key');
      const prev = readJson(join(target, 'source.json'));
      const shape = (() => { try { return collect(target); } catch { return null; } })();
      const boards = shape ? (shape.canvas ? parseBoards(readJson(join(target, shape.canvas)) ?? {}) : []) : prev?.boards ?? [];
      const tickets = withBoards(args, boards, shape?.canvas ?? join(target, 'source.json'));
      const s = writeRecord(target, {
        url, version, fetched_at: opt(rest, '--fetched-at') ?? new Date().toISOString(),
        dir: opt(rest, '--epic') ?? prev?.dir ?? tickets[0].key, tickets, kind: shape?.kind, boards,
        ...(shape?.deck ? { slides: shape.slides } : {}),
        ...(shape ? { home: shape.home.split(sep).join('/'), remote: shape.remote } : {}),
      });
      console.log(`wrote: ${join(target, 'source.json')} (version ${s.version}; ${s.kind ?? 'unknown kind'}; tickets ${s.tickets.map((t) => t.key).join(' ')})`);
    },
    save(target, rest) {
      if (!target) fail('usage: desk-design save <src> --key <K> [--epic <E>] [--url <u> --version <v>]');
      const tickets = ticketsFromArgs(rest);
      if (!tickets.length) fail('save needs --key');
      const shared = sharedOpt(rest);
      const root = toplevel(); const dir = designDir();
      const r = save(resolve(target), {
        root, dir, tickets, epic: opt(rest, '--epic'), url: opt(rest, '--url'), version: opt(rest, '--version'),
        fetchedAt: opt(rest, '--fetched-at'),
      });
      const was = r.previous && String(r.previous) !== String(r.source.version) ? `, replacing version ${r.previous}` : '';
      console.log(`saved: ${r.path} (${r.files.length} files, version ${r.source.version}${was}${r.reused ? ', the folder already holding this artifact' : ''})`);
      for (const d of r.dropped) console.log(`dropped: ${d} (a rendered screenshot: desk-design render draws them on demand)`);
      for (const u of r.remote) console.log(`remote: ${u} (loads from the network, so it will not render offline)`);
      console.log(`design: ${r.source.url} · ${r.path}`);
      const share = sharingLine(shared, r.source.url);
      if (share) console.log(share);
    },
    attach(target, rest) {
      const key = opt(rest, '--key');
      if (!target || !key) fail('usage: desk-design attach <saved dir> --key <K>');
      let perm = null;
      try { perm = E.permission('jira-edit'); } catch (e) { if (!(e instanceof E.NoRepoConfigError)) throw e; }
      const jira = (args) => execFileSync('desk-jira', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      let r;
      try { r = attachScreens(resolve(target), { key, perm, jira }); }
      catch (e) { if (e.stderr !== undefined) fail(`desk-jira ${e.spawnargs?.slice(1, 3).join(' ') ?? ''} failed: ${String(e.stderr || e.message).trim()}`); throw e; }
      const why = r.perm === null ? 'there is no desk config for this repo to grant it (/desk-setup)' : `config §3 ${E.permissionKey('jira-edit')} is "${r.perm}"`;
      if (r.state === 'refused') console.log(`not attached: ${why}, so no screens go on ${key}; attach them by hand from ${join(target, 'screens')}/`);
      else if (r.state === 'none') console.log(`not attached: no screens of ${key}'s boards in ${target}: render it first (desk-design render)`);
      else {
        for (const n of r.attached) console.log(`attached: ${n} to ${key}`);
        for (const n of r.replaced) console.log(`replaced: ${n}`);
      }
    },
    import(target, rest) {
      if (!target) fail('usage: desk-design import <file> --url <u> --key <K> [--key ...] [--epic <E>]');
      const r = importExport(resolve(target), { state: E.stateDir(), url: opt(rest, '--url'), tickets: withBoards(ticketsFromArgs(rest), [], ''), epic: opt(rest, '--epic') });
      const was = r.previous && String(r.previous) !== String(r.source.version) ? `, replacing version ${r.previous}` : '';
      console.log(`imported: ${r.path} (version ${r.source.version}${was}; sha256 ${r.source.sha256}; tickets ${r.source.tickets.map((t) => t.key).join(' ')})`);
    },
    propose() {
      // Retired: designs live on refs/desk/designs, so no PR commits one to a branch.
      fail('propose is retired: designs are not committed to a branch. Run desk-design save <snapshot dir> to put it in this checkout, then desk-design publish <saved folder> to push it to its design ref');
    },
    publish(target, rest) {
      const force = [target, ...rest].includes('--force');
      const src = [target, ...rest].find((a) => a && a !== '--force');
      if (!src) fail('usage: desk-design publish <snapshot dir | saved dir> [--force]');
      const root = toplevel(); const repo = E.ghRepo();
      let settings = null;
      try { settings = E.ghRepoSettings(repo); } catch { /* unreadable: publish keeps the design local */ }
      const visibility = settings?.visibility ?? (settings?.private === true ? 'private' : settings?.private === false ? 'public' : null);
      const r = publish(resolve(src), { root, dir: designDir(), ref: baseRef(root), state: E.stateDir(), force, visibility: visibility && String(visibility).toLowerCase() });
      for (const d of r.dropped ?? []) console.log(`dropped: ${d} (${basename(d) === '.DS_Store' ? 'Finder metadata, not a file of the design' : 'a rendered screenshot or its record: desk-design render draws them on demand'})`);
      if (r.state === 'public') console.log(`kept local: ${r.path}: the design stays on this machine because ${repo} is public, and anyone can fetch a public repo's refs`);
      else if (r.state === 'older') { console.log(`refused: ${r.ref} on origin holds version ${r.newer}, newer than version ${r.version} being published, so nothing was pushed; re-save the newer version, or publish --force to make version ${r.version} the newest`); process.exit(3); }
      else {
        if (r.state === 'unchanged') console.log(`unchanged: ${r.ref} on origin already holds version ${r.version} (${r.sha.slice(0, 7)})`);
        else console.log(`published: ${r.ref} on origin (${r.sha.slice(0, 7)}, version ${r.version}${r.parent ? `, after ${r.parent.slice(0, 7)}` : ', its first version'})`); // cut-ok: commit shas
        for (const u of r.remote) console.log(`remote: ${u} (loads from the network, so it will not render offline)`);
      }
    },
    fetch(target, rest) {
      const root = toplevel(); const dir = designDir();
      const f = fetchDesignRefs(root);
      if (!f.ok) { console.log(`offline: could not fetch the design refs from origin (${f.error}); the designs this clone already holds are unchanged`); process.exit(3); }
      const names = [target, ...rest].filter(Boolean);
      const all = names.length ? names : designsOnRefs(root, dir, { any: true }).map((d) => d.name);
      if (!all.length) console.log('none: origin has no published designs');
      for (const name of all) {
        const u = unpackDesign(root, dir, name);
        if (u.state === 'tracked') console.log(`skipped: ${u.path} is tracked on this branch, so it is read from there`);
        else if (u.state === 'local') console.log(`kept: ${u.path} holds files no version of ${u.ref} has, such as a save not yet published: publish it, or remove the folder to fetch`);
        else if (u.state === 'current') console.log(`current: ${u.path} already holds version ${u.version} from ${u.ref}`);
        else console.log(`fetched: ${u.path} (${u.files} files, version ${u.version}, from ${u.ref})`);
        if (u.kept?.length) console.log(`  left as tracked: ${u.kept.join(', ')}`);
      }
    },
    status(target, rest) {
      const version = opt(rest, '--version');
      if (!target || !version) fail('usage: desk-design status <saved dir | artifact URL> --version <v>');
      const s = /^https?:\/\//i.test(target) ? status(target, version, { root: toplevel(), dir: designDir() }) : status(target, version);
      if (s.state === 'unsaved') { console.log(`unsaved: no saved copy of ${target}`); process.exit(4); }
      if (s.state === 'current') console.log(`current: the saved copy is version ${s.saved}`);
      else { console.log(`newer: saved version ${s.saved}, the artifact is at ${version}; re-save it with desk-design save`); process.exit(3); }
    },
    check(target, rest) {
      if (!target) fail('usage: desk-design check <KEY | ticket file> [--key <K>]');
      const root = toplevel(); const dir = designDir();
      const findings = checkTicket(loadIssue(target, opt(rest, '--key')), { root, dir, state: E.stateDir(), refs: publishedDesigns(root, dir) });
      for (const f of findings) console.log(`${f.severity}: ${f.message}`);
      if (!findings.length) console.log('ok: no unsaved Claude Design canvas');
      process.exit(findings.some((f) => f.severity === 'blocking') ? 1 : 0);
    },
    snapshots(target, rest) {
      if (!target) fail('usage: desk-design snapshots <KEY | ticket file> [--key <K>]');
      const issue = loadIssue(target, opt(rest, '--key'));
      const text = issue.text ?? issue.fields?.description;
      // The folder a canvas is saved or published in, where this checkout can tell; else snapshots only.
      let fact = null;
      try {
        const root = toplevel(); const dir = designDir();
        fact = designFact(text, { root, dir, ref: baseRef(root), state: E.stateDir(), key: issue.key, refs: refsFor(text, root, dir) });
      } catch { fact = designFact(text, { state: E.stateDir(), key: issue.key }); }
      for (const s of fact.canvases) console.log(`${s.url}\t${s.snapshot ?? '-'}\t${s.saved ?? '-'}`);
    },
    shadow: (target, rest) => SUBCOMMANDS.prepare(target, rest, 'shadow'),
    async prepare(target, rest, cmd = 'prepare') {
      if (!target) fail(`usage: desk-design ${cmd} <KEY | ticket file> [--key <K>]`);
      const root = toplevel(); let dir = null;
      try { dir = designDir(); } catch { /* §2 Design canvases directory is none */ }
      if (!dir) { console.log('none: this repo saves no designs'); process.exit(0); }
      const issue = loadIssue(target, opt(rest, '--key'));
      const refs = refsFor(issue.text ?? issue.fields?.description, root, dir);
      const base = baseRef(root);
      // shadow is prepare with nothing rendered: a copy whose render is not of its version is named instead.
      const renderDir = cmd === 'shadow' ? () => ({ code: 0, out: '' }) : (abs) => renderUnderLock(abs);
      const r = prepare(issue, { root, dir, ref: base, state: E.stateDir(), refs, renderDir });
      if (r.shadowed.length) {
        const { recordShadows } = await import('./design-refs-log.mjs');
        let logged = null;
        try { logged = recordShadows(E.repoStateOf(E.stateDir()), { repo: E.repoSlug(), base, shadows: r.shadowed }); } catch (e) { console.log(`warning: design: the shadowing copies were not logged (${e.message})`); }
        for (const s of r.shadowed) {
          const said = !logged ? '' : logged.some((x) => x.path === s.path && x.ref === s.ref) ? '; finding logged' : '; finding already logged';
          console.log(`shadowed: ${s.path} on ${base} differs from ${s.ref}, so this worktree reads the ref (its tracked files are skip-worktree here alone)${said}`);
        }
      }
      for (const f of r.fetched) console.log(`fetched: ${f}`);
      for (const p of r.rendered) console.log(cmd === 'shadow' ? `not rendered: ${p} has no render of its version yet (desk-design render)` : `rendered: ${p}`);
      for (const w of r.warnings) console.log(`warning: ${w}`);
      // With nothing rendered, prepare parks only on a linked design with no copy: copies names it.
      if (r.park && cmd === 'shadow') { console.log(`missing: a design ${issue.key} links has no copy here (desk-design copies ${target})`); process.exit(5); }
      if (r.park) { console.log(`park: ${r.park}`); process.exit(5); }
      if (!r.fetched.length && !r.rendered.length) console.log('ready: nothing to fetch or render');
    },
    unshadow() {
      const root = toplevel(); let dir = null;
      try { dir = designDir(); } catch { /* §2 Design canvases directory is none */ }
      const { restored, held } = dir ? unshadowDesigns(root, dir) : { restored: [], held: [] };
      if (restored.length) console.log(`unshadowed: ${restored.length} tracked design file(s) restored as the branch has them`);
      for (const h of held) console.log(`held: ${h.path} was left shadowed, as no version of its design ref has ${h.files.join(', ')}, such as a save not yet published: git refuses a move that changes its tracked files`);
      if (!restored.length && !held.length) console.log('none: no design file is shadowed here');
      if (held.length) process.exit(3);
    },
    copies(target, rest) {
      if (!target) fail('usage: desk-design copies <KEY | ticket file> [--key <K>]');
      const issue = loadIssue(target, opt(rest, '--key'));
      // A repo that saves no canvases still has snapshots to read.
      const root = toplevel(); let dir = null;
      try { dir = designDir(); } catch { /* §2 Design canvases directory is none */ }
      const refs = dir ? publishedDesigns(root, dir) : null;
      if (refs?.offline) console.error(offlineNote(refs));
      // A published design is read from the folder it unpacks to, refreshed to the ref's version.
      const copies = readCopies(issue.text ?? issue.fields?.description, { root, dir, ref: baseRef(root), state: E.stateDir(), refs });
      for (const c of copies) console.log(`${c.url}\t${c.copy ?? '-'}`);
      process.exit(copies.some((c) => !c.copy) ? 1 : 0);
    },
    async render(target, rest) {
      if (!target) fail('usage: desk-design render <saved dir> [--widths <w,w>]');
      const widths = parseWidths(opt(rest, '--widths'));
      // Playwright loads at launch, so a missing one fails as a missing browser, naming the design.
      const chromium = { launch: async (...a) => (await playwrightChromium()).launch(...a) };
      const s = await render(resolve(target), { chromium, state: stateOrNull(), widths });
      console.log(`rendered: ${join(target, SCREENS)}/ (${s.images.length} images, version ${s.version}; git-ignored)`);
      for (const w of s.widths) {
        if (w.drawn.length) console.log(`  ${w.width}px drawn: ${w.drawn.join(', ')}`);
        if (w.not_drawn.length) console.log(`  ${w.width}px ${NOT_DRAWN}: ${w.not_drawn.join(', ')}`);
      }
    },
    async compare(target, rest) {
      const storybook = opt(rest, '--storybook'); const out = opt(rest, '--out');
      if (!target || !storybook || !out) fail('usage: desk-design compare <saved dir> --storybook <built folder> --out <dir> [--boards <a,b>] [--widths <w,w>]');
      const widths = parseWidths(opt(rest, '--widths'));
      // Playwright loads at launch, so a --boards name matching no board exits 2 even with none installed.
      const chromium = { launch: async (...a) => (await playwrightChromium()).launch(...a) };
      const r = await compare(resolve(target), { chromium, state: stateOrNull(), storybook: resolve(storybook), out: resolve(out), boards: opt(rest, '--boards') ?? [], widths });
      for (const p of r.pairs) {
        console.log(`pair: ${p.board} = story ${p.story.id} (${p.by === 'story' ? 'its id or title and name' : 'its title'} matches the board)`);
        for (const s of p.shots) console.log(`  ${s.width}px${s.drawn ? ' (drawn)' : ` (${NOT_DRAWN})`}: ${s.canvas} ${s.built}`);
        for (const n of [...new Set(p.shots.flatMap((s) => s.notes))]) console.log(`  note: the story could not load ${n}`);
      }
      for (const u of r.unmatched) console.log(`not compared: ${u}: no story's id or title matches the board's name`);
      console.log(`compared: ${r.pairs.length} of ${r.pairs.length + r.unmatched.length} boards, images in ${out}`);
    },
    estimate(target, rest) {
      if (!target) fail('usage: desk-design estimate <saved dir> [--key <K>]');
      const source = readJson(join(target, 'source.json'));
      if (!source) fail(`no source.json in ${target}: save the canvas first (desk-design save)`);
      const key = opt(rest, '--key') ?? null;
      for (const l of estimateLines(uploadEstimate(source, { key, themeCount: themes().length }), { key })) console.log(l);
    },
    migrate(target, rest) {
      // Its own process: design-migrate.mjs imports this module, which is still evaluating here.
      if ([target, ...rest].some((a) => a !== undefined && a !== '--all')) fail('usage: desk-design migrate [--all]');
      const r = spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'design-migrate.mjs'), ...(target ? [target] : [])], { stdio: 'inherit' });
      process.exit(r.status ?? 2);
    },
};

if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, target, ...rest] = process.argv.slice(2);
  try {
    if (Object.hasOwn(SUBCOMMANDS, cmd)) await SUBCOMMANDS[cmd](target, rest);
    else {
      fail('usage: desk-design.mjs write|save|import|publish|fetch|migrate|status|check|snapshots|prepare|unshadow|shadow|copies|render|attach|compare|estimate ... (see the top of the file)');
    }
  } catch (e) {
    console.error(`desk-design: ${e.message}`);
    process.exit(typeof e.code === 'number' ? e.code : 2);
  }
}
