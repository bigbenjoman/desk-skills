// Arena's coding board as a source of the catalogue (models-catalogue.mjs FEEDS): how each model scored on coding tasks,
// the range its score is within, its rank and the day Arena gave the board. It is for information alone: nothing is
// ranked, passed or routed by it.
//
// It is read from Arena's public dataset by Hugging Face's rows API, which asks for no key and gives at most PAGE rows at a
// time: { rows: [{ row_idx, row, truncated_cells }], num_rows_total, partial }. A row names its model with the effort it ran
// at, as in `GPT-6.3 Astra (Max)`. The board is taken whole or not at all, so one row in another form refuses it.
import { isRealDay } from './machine.mjs';
import { MISSING, isObject, text } from './models-common.mjs';

export const ARENA = 'arena-coding';
export const ARENA_URL = 'https://datasets-server.huggingface.co/filter?dataset=lmarena-ai%2Fleaderboard-dataset&config=agent_task_outcome&split=latest&where=%22category%22%3D%27code%27';
// Whom its scores are credited to, and the terms the dataset is published under.
export const ARENA_SITE = 'arena.ai';
export const ARENA_RIGHTS = Object.freeze({ licence: 'CC BY 4.0', attribution: 'Arena', rights_until: null });
const PAGE = 100, MAX_PAGES = 20;

// ---- the board ---------------------------------------------------------------------------------------------
const pagesIn = (body) => Math.ceil(body.num_rows_total / PAGE);
// Why page `n` of a board whose earlier pages gave `total` pages is not one, or null.
function pageFault(body, n, total) {
  if (!isObject(body) || !Array.isArray(body.rows) || !body.rows.length || !Number.isSafeInteger(body.num_rows_total)) return 'it is not a page of rows';
  if (body.partial !== false) return 'it says it holds only part of the board';
  if (body.rows.length !== Math.min(PAGE, body.num_rows_total - (n - 1) * PAGE)) return 'its number of rows does not add up';
  if (total !== null && pagesIn(body) !== total) return 'the number of pages changed while it was read';
  return pagesIn(body) > MAX_PAGES ? `it says there are ${pagesIn(body)} pages, and Desk reads at most ${MAX_PAGES}` : null;
}
export const ARENA_PAGES = { at: (url, n) => `${url}&offset=${(n - 1) * PAGE}&length=${PAGE}`, fault: pageFault, total: pagesIn };

// What a row holds beyond a path and its prices, of which a board has none.
export const ARENA_FIELDS = ['name', 'organization', 'licence', 'score', 'low', 'high', 'rank', 'board_at'];
const NO_PRICE = { currency: null, input: null, output: null, cache_read: null, cache_write: null };
const NO_PRICE_WHY = Object.fromEntries(Object.keys(NO_PRICE).map((k) => [k, 'not_applicable']));

// The rows of page `body` as catalogue rows, each known by its name on the board. One of another board has no path.
export function arenaRows(body) {
  return body.rows.map((r) => {
    const m = r?.row;
    if (!isObject(m) || !text(m.model_name) || m.category !== 'code') return { path: null };
    const [organization, licence] = [m.organization, m.license].map((v) => (v === '' ? null : v));
    return { path: encodeURIComponent(m.model_name.toWellFormed()), ...NO_PRICE, name: m.model_name, organization, licence, score: m.index_score, low: m.index_score_ci_lower, high: m.index_score_ci_upper,
      rank: m.rank, board_at: m.leaderboard_publish_date,
      missing: { ...NO_PRICE_WHY, ...(organization === null ? { organization: 'not_published' } : {}), ...(licence === null ? { licence: 'not_published' } : {}) } };
  });
}
// Why what row `r` holds beyond a path and its prices is not sound, or null.
export function arenaFault(r) {
  if (!text(r.name)) return 'invalid_name';
  if (['organization', 'licence'].some((f) => (r[f] === null ? !MISSING.includes(r.missing?.[f]) : !text(r[f])))) return 'invalid_field';
  if (![r.score, r.low, r.high].every(Number.isFinite) || r.low > r.score || r.score > r.high) return 'invalid_score';
  if (!Number.isSafeInteger(r.rank) || r.rank < 1) return 'invalid_rank';
  return isRealDay(r.board_at) ? null : 'invalid_date';
}
// Why `rows`, every page's, are not one whole board, or null.
export function boardFault(rows) {
  const bad = rows.findIndex((r) => r.path === null || arenaFault(r));
  if (bad >= 0) return `row ${bad + 1}${text(rows[bad].name) ? ` (${rows[bad].name})` : ''} can't be read`;
  return new Set(rows.map((r) => r.board_at)).size > 1 ? 'its rows are of boards given on different days' : null;
}

// ---- which model a row is of -------------------------------------------------------------------------------
// The effort or mode a name ends with, which is how the model ran and no part of what it is called.
const SETTING = /\s*\((?:max|xhigh|high|medium|low|minimal|none|(?:non-)?(?:reasoning|thinking))\)$/i;
export const nameOf = (name) => name.replace(SETTING, '');
// Names that differ only in case, spaces, hyphens or underscores are one name.
const spelt = (name) => nameOf(name).toLowerCase().replace(/[\s_-]+/g, ' ');
// Arena dates a release by its whole day (`20261214`) where others leave out the year (`1214`).
const keyOf = (name) => spelt(name).replace(/ 20\d\d((?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))$/, ' $1');

// Which of the models Desk holds each of a board's `rows` is of, by exact name: `models` the snapshot's ({ id, release }),
// then `listed` those of Artificial Analysis's list ({ name, creator }). A name that fits two is given to neither, and of
// one model's rows at several efforts the best score is its.
//   -> { of: Map of model id -> row, others: [{ row, creator }] for one only the list holds, unmatched: [name] }
export function matchBoard(rows, models, listed) {
  const held = Map.groupBy(models, (m) => keyOf(m.release)), known = Map.groupBy(listed, (m) => keyOf(m.name));
  const of = new Map(), others = [], unmatched = [];
  for (const [key, its] of Map.groupBy(rows, (r) => keyOf(r.name))) {
    const row = its.reduce((a, b) => (b.score > a.score ? b : a)), mine = held.get(key) ?? [], theirs = known.get(key) ?? [];
    const one = new Set(its.map((r) => spelt(r.name))).size === 1;
    if (one && mine.length === 1) of.set(mine[0].id, row);
    else if (one && !mine.length && new Set(theirs.map((m) => m.creator)).size === 1) others.push({ row, creator: theirs[0].creator });
    else unmatched.push(...its.map((r) => r.name));
  }
  return { of, others, unmatched };
}
// Whether the board says a model's weights are released: it names their licence, or calls the model proprietary.
export const isOpen = (row) => row.licence !== null && !/^(proprietary|unknown|none|n\/?a|-)$/i.test(row.licence);
