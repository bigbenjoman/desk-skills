// Artificial Analysis's free feed as a source of the catalogue (models-catalogue.mjs FEEDS): every model it lists,
// with its creator, release date, general scores, list prices and speeds. It asks for a key and comes in pages.
//
// A page is { intelligence_index_version, pagination: { page, page_size, total_pages, has_more }, data: [model] }. A
// field it sends as null is kept as missing. It always sends the coding index as null, so that is not read: the coding
// scores are another source's (models-scores.mjs).
import { join } from 'node:path';
import { deskConfigRoot } from './desk-env.mjs';
import { isRealDay } from './machine.mjs';
import { MISSING, isObject, text } from './models-common.mjs';

export const GENERAL = 'artificial-analysis';
export const GENERAL_URL = 'https://artificialanalysis.ai/api/v2/language/models/free';
export const generalKeyFile = () => join(deskConfigRoot(), 'artificial-analysis-key');
// The most pages one read takes, so a feed that never ends cannot use up the key's requests for the day.
const MAX_PAGES = 20;

// ---- a page ------------------------------------------------------------------------------------------------
// Why page `n` of a feed whose earlier pages gave `total` pages is not one, or null.
function pageFault(body, n, total) {
  const p = body?.pagination;
  if (!isObject(p) || !Array.isArray(body.data) || !body.data.length) return 'it is not a page of models';
  if (p.page !== n || !Number.isSafeInteger(p.total_pages) || p.total_pages < n || p.has_more !== n < p.total_pages) return 'its page numbers do not add up';
  if (total !== null && p.total_pages !== total) return 'the number of pages changed while it was read';
  return p.total_pages > MAX_PAGES ? `it says there are ${p.total_pages} pages, and Desk reads at most ${MAX_PAGES}` : null;
}
export const GENERAL_PAGES = { at: (url, n) => `${url}?page=${n}`, fault: pageFault, total: (body) => body.pagination.total_pages };

// ---- a model -----------------------------------------------------------------------------------------------
const PRICES = { input: 'price_1m_input_tokens', output: 'price_1m_output_tokens', cache_read: 'price_1m_cache_hit_tokens', cache_write: 'price_1m_cache_write_tokens' };
const SCORES = Object.fromEntries(['intelligence', 'agentic', 'economics', 'engineering', 'finance_and_accounting', 'healthcare_and_medical', 'legal', 'strategy_and_ops']
  .map((k) => [`${k}_index`, `artificial_analysis_${k}_index`]));
const SPEEDS = { output_tokens_per_second: 'median_output_tokens_per_second', first_token_seconds: 'median_time_to_first_token_seconds',
  first_answer_token_seconds: 'median_time_to_first_answer_token_seconds', response_seconds: 'median_end_to_end_response_time_seconds' };
// What a row holds beyond a path and its prices.
export const GENERAL_FIELDS = ['name', 'creator', 'released', 'index_version', ...Object.keys(SCORES), ...Object.keys(SPEEDS)];

// A dollar price for a million tokens in whole millionths, NaN where it cannot be read.
const micros = (v) => {
  if (v == null) return null;
  const m = typeof v === 'number' ? Math.round(v * 1e6) : NaN;
  return m === 0 && v > 0 ? NaN : m;
};
// Block `block` of a model by our names, each value through `read`. The feed may send the whole block as null, but one
// it leaves out, or one without its `main` field, is no longer the form this reads.
function blockOf(block, names, main, read = (v) => v ?? null) {
  if (block !== null && !(isObject(block) && Object.hasOwn(block, main))) return null;
  return Object.fromEntries(Object.entries(names).map(([ours, theirs]) => [ours, read(block?.[theirs])]));
}
// Text less the space around it, anything else as it is.
const trimmed = (v) => (typeof v === 'string' ? v.trim() : v);
// No model answers in no time, so a zero speed is the feed's blank.
const speed = (v) => (v === 0 ? null : v ?? null);

// The models of page `body` as catalogue rows, each known by the feed's own id, which a new name does not change. One not
// in the form this reads is left with its id alone, which sets it aside.
export function generalRows(body) {
  const version = body.intelligence_index_version ?? null;
  return body.data.map((m) => {
    const prices = blockOf(m?.pricing, PRICES, PRICES.input, micros), scores = blockOf(m?.evaluations, SCORES, SCORES.intelligence_index), speeds = blockOf(m?.performance, SPEEDS, SPEEDS.output_tokens_per_second, speed);
    if (!prices || !scores || !speeds || m.release_date === undefined || m.model_creator === undefined) return { path: m?.id ?? null, currency: null };
    const row = { path: m.id, currency: Object.values(prices).some((p) => p !== null) ? 'USD' : null, ...prices,
      name: trimmed(m.name), creator: trimmed(m.model_creator?.name) || null, released: m.release_date, index_version: version === null ? null : String(version), ...scores, ...speeds };
    return { ...row, missing: Object.fromEntries(Object.keys(row).filter((f) => row[f] === null).map((f) => [f, 'not_published'])) };
  });
}

// Why what row `r` holds beyond a path and its prices is not sound, or null.
export function generalFault(r) {
  if (!text(r.name)) return 'invalid_name';
  if (GENERAL_FIELDS.some((f) => r[f] === undefined || (r[f] === null && !MISSING.includes(r.missing?.[f])))) return 'missing_reason';
  if (['creator', 'index_version'].some((f) => r[f] !== null && !text(r[f]))) return 'invalid_field';
  if (r.released !== null && !isRealDay(r.released)) return 'invalid_date';
  if (Object.keys(SCORES).some((f) => r[f] !== null && !Number.isFinite(r[f]))) return 'invalid_score';
  return Object.keys(SPEEDS).some((f) => r[f] !== null && !(Number.isFinite(r[f]) && r[f] > 0)) ? 'invalid_speed' : null;
}
