// suite: models archive (coding scores read from Common Crawl's copy of a page, dated by the day it was archived, never ahead of later ones)
// layer: L2
// covers: desk/bin/models-archive.mjs desk/bin/models-scores.mjs desk/bin/models-benchmarks.mjs desk/bin/models-owner.mjs desk/bin/desk-ui-models.mjs desk/bin/bounded-fetch.mjs
// Every model and score here is made up, under a throwaway HOME, and a fake fetch stands in for the archive, so nothing
// reaches a network. The page, its archive record and the index's lines have the form of the real ones (2026-12-26).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { scratch } from './scratch.mjs';

const T = scratch('models-archive-');
const HOME = join(T, 'home'), CONFIG = join(HOME, '.config', 'desk');
mkdirSync(CONFIG, { recursive: true });
Object.assign(process.env, { HOME, DESK_CONFIG_ROOT: CONFIG, DESK_MACHINE: join(T, 'machine.md'), DESK_USAGE_DIR: join(T, 'usage'), DESK_COST_DIR: join(T, 'costs') });
const { linesOf, takeArchive, takeWeekly } = await import('../desk/bin/models-archive.mjs');
const { archiveDue, archiveGaps, archiveStamp } = await import('../desk/bin/models-owner.mjs');
const { FLOWS, check } = await import('../desk/bin/promises.mjs');
const { refreshScores } = await import('../desk/bin/models-scores.mjs');
const { readBenchmarks } = await import('../desk/bin/models-benchmarks.mjs');
const { modelsRead } = await import('../desk/bin/desk-ui-models.mjs');

let fails = 0;
const t = (name, got, want) => { const [g, w] = [JSON.stringify(got), JSON.stringify(want)]; const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };

const NOW = Date.parse('2026-12-26T14:24:00Z'), DAY = 24 * 60 * 60 * 1000;
const NOV = '20261119052805', DEC = '20261210101010';

// ---- a made-up page, and the archive that holds it
const score = (displayLabel, indexScore, costUsd, agentWallTimeSec) => ({ id: displayLabel, displayLabel, evals: [{ mean: { reward: 0.5 } }], indexScore, mean: { reward: indexScore, costUsd, agentWallTimeSec }, sums: { costUsd: 900 } });
const ROWS = [score('Claude Code - Glint 3 (High)', 0.6, 1.64, 894), score('Claude Code - Glint 3 (Max, Default Fallback)', 0.62, 10.92, 3960), score('Codex - Harbour 2 (Xhigh)', 0.7, 2.5, 522)];
const PAIR = 'Relay CLI - Glint 3 Max + Harbour 2 High';
const push = (s) => `<script>self.__next_f.push(${JSON.stringify([1, s]).replaceAll('<', '\\u003c')})</script>`;
// The stream's rows in several pushes, one cut through a score, after a text row with no line end of its own.
function page(rows, { version = '2.1', stream = null } = {}) {
  const text = 'M22 9.8 "quoted": [ é';
  const s = stream ?? `1:"$Sreact.fragment"\n:HL["/a.css","style"]\n27:T${Buffer.byteLength(text).toString(16)},${text}31:["$","section",null,{"children":["$","$L34",null,{"rows":${JSON.stringify(rows)}}]}]\n32:I[1,["2"],"X"]\n`;
  const cut = Math.floor(s.length * 0.6);
  return `<html><body><h2>Coding Agent Index</h2><div>Coding Agent Index v${version} · Higher is better</div><script>self.__next_f.push([0])</script>${push(s.slice(0, cut))}${push(s.slice(cut))}</body></html>`;
}
const dated = (ts) => ts.replace(/^(....)(..)(..)(..)(..)(..)$/, '$1-$2-$3T$4:$5:$6Z');
const record = (html, ts, more = '') => gzipSync(`WARC/1.0\r\nWARC-Type: response\r\nWARC-Date: ${dated(ts)}\r\nWARC-Target-URI: https://artificialanalysis.ai/agents/coding-agents\r\n${more}\r\nHTTP/1.1 200 \r\ncontent-type: text/html\r\n\r\n${html}\r\n\r\n`);
const answer = (status, body = '', headers = {}) => new Response(body, { status, headers });
// An archive whose crawls hold `copies`, { <crawl>: [{ ts, html, more?, status? }] }. `trouble(url, n)` may answer request n itself.
function archive(copies, trouble = () => null) {
  const a = { asked: [], ranges: [], waits: [] };
  const fileOf = (id, i) => `crawl-data/${id}/segments/1793958865327.93/warc/${id}-0063${i}.warc.gz`;
  a.fetch = async (url, init) => {
    a.asked.push(url);
    const got = trouble(url, a.asked.length);
    if (got) return got;
    if (url === 'https://index.commoncrawl.org/collinfo.json') return answer(200, JSON.stringify(['CC-MAIN-2026-51', 'CC-MAIN-2026-47', 'CC-MAIN-2026-43', 'CC-MAIN-2009-2010'].map((id) => ({ id, name: id }))));
    const id = /org\/(CC-MAIN-\d{4}-\d{2})-index\?url=artificialanalysis\.ai\/agents\/coding-agents&output=json$/.exec(url)?.[1];
    if (id) {
      if (!copies[id]) return answer(404, '{"message": "No Captures found"}');
      return answer(200, copies[id].map(({ ts, html, more, status = '200' }, i) => JSON.stringify({ urlkey: 'x', timestamp: ts, status, length: String(record(html, ts, more).length), offset: '7', filename: fileOf(id, i) })).join('\n') + '\n');
    }
    for (const [crawl, list] of Object.entries(copies)) for (const [i, c] of list.entries()) if (url === `https://data.commoncrawl.org/${fileOf(crawl, i)}`) { a.ranges.push(init.headers.range); return answer(206, record(c.html, c.ts, c.more)); }
    return answer(500);
  };
  a.options = { fetch: a.fetch, clock: () => NOW, sleep: async (ms) => { a.waits.push(ms); } };
  return a;
}
const NOVEMBER = (html = page(ROWS), more) => ({ 'CC-MAIN-2026-47': [{ ts: '20261116222211', html: page([]) }, { ts: NOV, html, more }, { ts: '20261119060000', html, status: '301' }] });

// ---- a desk
const row = (model, effort, value, usd, min, more = {}) => ({ harness: 'Claude Code', model, effort, score: value, usd, flag: false, min, ...more });
const TERMS = { terms: 'Example terms', attribution: 'Example Analysis' };
const KNOWN = [{ model: 'Glint 3', publisher: 'Glint', weights: 'open', licence: 'MIT' }, { model: 'Harbour 2', publisher: 'Harbour', weights: 'closed' }];
let owners = 0;
// One holding the scores saved on `day`, read by this computer.
function desk(day, rows = [row('Glint 3', 'high', 50, 2, 20), row('Harbour 2', 'xhigh', 55, 3, 9, { harness: 'Codex' })], given = {}) {
  const owner = `owner-${++owners}`;
  writeFileSync(join(CONFIG, 'models-owner'), `${owner}\n`);
  if (day) refreshScores(owner, JSON.stringify(rows), { date: day, ...TERMS, details: KNOWN, ...given }, { now: NOW });
  const d = { owner };
  d.take = (a, more) => takeArchive(owner, more, a.options);
  d.all = () => readBenchmarks(owner, { now: NOW }).results.independent;
  d.find = (release, effort, date = '2026-11-19') => d.all().find((r) => r.release === release && r.effort === effort && r.as_of.startsWith(date));
  d.catalogue = async (query = 'order=balance&harness=any') => (await modelsRead('/api/models', query, NOW)).body;
  d.source = async () => (await modelsRead('/api/sources', '', NOW)).body.items.find((i) => i.kind === 'scores');
  d.ranking = async (query) => { const c = await d.catalogue(query); return JSON.stringify([c.ranking, c.items.filter((m) => m.rank).map((m) => [m.release, m.rank, m.best_effort, m.efforts.filter((e) => e.score != null)])]); };
  return d;
}
const figures = (r) => ['coding_index', 'cost_per_task', 'time_per_task'].map((k) => r.figures[k].value);

// ---- AC1, AC4, AC8, AC11: a copy taken
{
  const d = desk('2026-11-01'), a = archive(NOVEMBER(page([...ROWS, score(PAIR, 0.9, 1, 60)])));
  const got = await d.take(a);
  t('AC1 the newest copy is imported', [got.status, got.took, got.as_of], ['taken', 3, '2026-11-19T00:00:00Z']);
  const max = d.find('Glint 3', 'max');
  t('AC1 with its score, cost, time and effort', [figures(max), figures(d.find('Harbour 2', 'xhigh'))], [[62, 10920000, 3960], [70, 2500000, 522]]);
  t('a default fallback marks the cost', [max.figures.cost_per_task.caveat, d.find('Glint 3', 'high').figures.cost_per_task.caveat ?? null], [true, null]);
  t('it is credited to the source, and says which copy it is from', [max.source.site, max.source.attribution, max.version, max.source.archive.startsWith('https://data.commoncrawl.org/crawl-data/CC-MAIN-2026-47/')], ['artificialanalysis.ai', 'Example Analysis', '2.1', true]);
  t('AC8 a row of two models is left out by name', linesOf(got), ['Took 3 results and left out 1.', 'Archived on 19 November 2026. Coding Agent Index v2.1.', `Left out ${PAIR} (1 result). It runs two models together.`]);
  t('AC1 newer than what was in force, its scores are ranked and date the header', [(await d.catalogue()).ranking.scores_read_at, (await d.source()).good_at], ['2026-11-19T00:00:00Z', '2026-11-19T00:00:00Z']);
  t('AC11 only Common Crawl is asked, and for the page\'s bytes alone', [[...new Set(a.asked.map((u) => new URL(u).host))], a.ranges.length, a.ranges[0].startsWith('bytes=7-')], [['index.commoncrawl.org', 'data.commoncrawl.org'], 1, true]);

  const before = JSON.stringify(d.all()), b = archive(NOVEMBER());
  const again = await d.take(b);
  t('AC4 with no newer copy it says so and imports nothing', [linesOf(again), JSON.stringify(d.all()) === before, b.ranges], [['The archive has no copy newer than the one taken, archived on 19 November 2026. Nothing was imported.'], true, []]);
  t('AC1 a later copy is then taken', [(await d.take(archive({ ...NOVEMBER(), 'CC-MAIN-2026-51': [{ ts: DEC, html: page(ROWS) }] }))).as_of, d.all().filter((r) => r.source.archive).length], ['2026-12-10T00:00:00Z', 6]);
}
t('with no copy in any crawl it says that', linesOf(await desk('2026-11-01').take(archive({}))), ['The archive has no copy of the page in its last 6 crawls. Nothing was imported.']);

// ---- AC2: an older copy
{
  // It scores a model and an effort the later reading does not, and one of the later reading's has no cost there.
  const d = desk('2026-12-23', [row('Glint 3', 'high', 50, 2, 20), row('Harbour 2', 'xhigh', 55, null, 9, { harness: 'Codex' })]);
  const queries = ['order=balance&harness=any', 'order=balance', 'order=cost&harness=any'], ranks = () => Promise.all(queries.map(d.ranking));
  const before = await ranks(), later = JSON.stringify(d.all());
  const got = await d.take(archive(NOVEMBER(page([...ROWS, score('Codex - Nova 1 (High)', 0.99, 0.1, 10)]))), { details: [{ model: 'Nova 1', publisher: 'Nova', weights: 'closed' }] });
  t('AC2 it is imported', [got.status, got.took], ['taken', 4]);
  t('AC2 the later scores are as they were', JSON.stringify(d.all().filter((r) => !r.source.archive)) === later, true);
  t('AC2 the ranking and the header date too, in every order', JSON.stringify(await ranks()) === JSON.stringify(before), true);
  t('AC2 as is the source\'s own date', (await d.source()).good_at, '2026-12-23T00:00:00Z');
  const { items } = await d.catalogue(), of = (release, effort) => { const m = items.find((x) => x.release === release); return [m.rank, ...m.efforts.filter((e) => e.effort === effort).map((e) => [e.coding_index, e.cost_micro, e.score, e.as_of])]; };
  t('a model only the copy has is shown under its date, unranked', of('Nova 1', 'high'), [null, [99, 100000, null, '2026-11-19T00:00:00Z']]);
  t('and so is an effort only the copy has', of('Glint 3', 'max')[1], [62, 10920000, null, '2026-11-19T00:00:00Z']);
  t('a later score with no cost is still the one shown', of('Harbour 2', 'xhigh')[1], [55, null, null, '2026-12-23T00:00:00Z']);
  const at = (release, effort) => `${items.find((x) => x.release === release).id}:${effort}`, differs = async (...ids) => (await modelsRead('/api/compare', `ids=${ids.join(',')}&harness=any`, NOW)).body.differs;
  t('AC2 nor is it ranked against a later score side by side, where two later ones are', [await differs(at('Glint 3', 'high'), at('Nova 1', 'high')), await differs(at('Glint 3', 'high'), at('Harbour 2', 'xhigh'))], [['history'], []]);
}
{
  const d = desk('2026-11-19'), before = await d.ranking();
  await d.take(archive(NOVEMBER()));
  t('a reading saved on the copy\'s own day is neither corrected nor outranked by it', [figures(d.all().find((r) => !r.source.archive && r.release === 'Harbour 2')), await d.ranking() === before], [[55, 3000000, 540], true]);
  t('nor is the copy the one a report of the scores in force gives, though it was imported later', readBenchmarks(d.owner, { now: NOW + DAY }).models.find((m) => m.release === 'Harbour 2').efforts.find((e) => e.effort === 'xhigh').coding_index.value, 55);
  refreshScores(d.owner, JSON.stringify([row('Glint 3', 'high', 51, 2, 20)]), { date: '2026-11-19' }, { now: NOW });
  t('nor does correcting that reading touch the copy\'s', d.all().filter((r) => r.release === 'Glint 3' && r.effort === 'high').map((r) => [!!r.source.archive, r.figures.coding_index.value]).sort(), [[false, 51], [true, 60]]);
}

// ---- AC3: another version
for (const [name, day] of [['older', '2026-12-23'], ['newer', '2026-11-01']]) {
  const d = desk(day);
  await d.take(archive(NOVEMBER(page(ROWS, { version: '2.0' }))));
  const ranked = (await d.catalogue()).items.flatMap((m) => m.efforts).filter((e) => e.score != null);
  t(`AC3 a copy of another version, ${name} than the scores in force, is never ranked with them`, [ranked.length > 0, [...new Set(ranked.map((e) => e.version))].length, d.find('Glint 3', 'high').version], [true, 1, '2.0']);
}

// ---- AC5: an index that is overloaded
{
  const d = desk('2026-11-01'), before = JSON.stringify(d.all());
  for (const [name, trouble, tries, why] of [
    ['is overloaded', (url) => (url.includes('-index?') ? answer(503) : null), 5, "the archive's index answered 503, after 4 failed tries"],
    ['cannot be reached', () => { throw new Error('no route'); }, 4, "the archive's index could not be reached, after 4 failed tries"],
    ['asks for a long wait', () => answer(429, '', { 'retry-after': '3600' }), 1, "the archive's index answered 429"],
    ['is not up yet for a crawl', (url) => (url.includes('-index?') ? answer(404, '<html>Not Found') : null), 2, "the archive's index answered 404"],
    ['refuses', () => answer(403), 1, "the archive's index answered 403"],
    ['sends it elsewhere', () => answer(302, '', { location: 'https://artificialanalysis.ai/' }), 1, "the archive's index answered with a redirect"],
    ['answers with a web page', () => answer(200, '<html>'), 1, "the archive's index gave an answer that isn't in the form Desk expects"],
    ['answers for a crawl with nothing at all', (url) => (url.includes('-index?') ? answer(200, '') : null), 2, "the archive's index gave an answer that isn't in the form Desk expects"],
    ['is well but its pages are not', (url) => (url.includes('//data.') ? answer(504) : null), 7, "the archive's store of pages answered 504, after 4 failed tries"],
  ]) {
    const a = archive(NOVEMBER(), trouble), got = await d.take(a), [line] = linesOf(got);
    t(`AC5 where the index ${name} the check stops and says it did not complete`, [got, a.asked.length, line.startsWith('The check did not complete'), /no (copy )?newer/.test(line)], [{ status: 'incomplete', why }, tries, true, false]);
  }
  t('AC5 and nothing is imported, nor counted as a check', [JSON.stringify(d.all()) === before, existsSync(archiveStamp(d.owner))], [true, false]);
  const spaced = archive(NOVEMBER(), (url, n) => (n === 2 || n === 3 ? answer(504) : null));
  t('AC5 one that recovers is asked again after longer and longer waits, one request at a time', [(await d.take(spaced)).status, spaced.waits], ['taken', [1000, 5000, 1000, 15000, 1000, 1000, 1000]]);
}

// ---- AC6: a page in another form
{
  const d = desk('2026-11-01'), before = JSON.stringify(d.all()), one = (o) => page([ROWS[0], { ...ROWS[1], ...o }]);
  const wrong = (label) => `a score has a label Desk can't read, ${JSON.stringify(label)}`;
  const cases = {
    'no scores': [page([]), 'it holds no scores in the form Desk knows'],
    'no version': [page(ROWS).replace(' v2.1', ''), 'it does not say which version of the index its scores are of'],
    'two versions': [`${page(ROWS)}Coding Agent Index v2.2`, 'it names more than one version of the index (2.1, 2.2)'],
    'scores cut short': [page([], { stream: `31:{"rows":${JSON.stringify(ROWS)}` }), 'its scores could not be read'],
    'a score with no label': [one({ displayLabel: undefined }), wrong(null)],
    'a label with no agent': [one({ displayLabel: 'Glint 3' }), wrong('Glint 3')],
    'an effort nobody knows': [one({ displayLabel: 'Codex - Glint 3 (Preview)' }), wrong('Codex - Glint 3 (Preview)')],
    'a score out of 100': [one({ indexScore: 62 }), `the score of ${ROWS[1].displayLabel} isn't in the form Desk knows`],
    'a cost in words': [one({ mean: { costUsd: '1.2', agentWallTimeSec: 60 } }), `the cost or time of ${ROWS[1].displayLabel} isn't in the form Desk knows`],
    'no cost anywhere': [page(ROWS.map((r) => ({ ...r, mean: { usd: 1, agentWallTimeSec: 60 } }))), 'none of its scores has a cost Desk can read'],
    'only two-model rows': [page([score(PAIR, 0.9, 1, 60)]), 'every score in it is of two models together'],
  };
  for (const [name, [html, why]] of Object.entries(cases)) t(`AC6 a page with ${name} is refused, says why and changes nothing`, [await d.take(archive(NOVEMBER(html))), JSON.stringify(d.all()) === before], [{ status: 'refused', why: `the copy archived on 19 November 2026 can't be used: ${why}` }, true]);
  t('AC6 as is one result given twice', (await d.take(archive(NOVEMBER(page([ROWS[0], ROWS[0]]))))).why, 'result 2 gives Glint 3 at high a second time');
  t('AC6 and a copy the archive cut short', (await d.take(archive(NOVEMBER(page(ROWS), 'WARC-Truncated: length\r\n')))).why, "the copy archived on 19 November 2026 can't be used: the archive kept only part of it");
  t('AC6 the refusal is what the command prints', linesOf({ status: 'refused', why: 'x' }), ['Refused: x. The scores in force are unchanged.']);
  t('a copy that was refused is not one taken', (await d.take(archive(NOVEMBER()))).status, 'taken');
}

// ---- AC7: gaps
{
  const d = desk('2026-11-01');
  await d.take(archive(NOVEMBER(page([ROWS[0], score('Codex - Harbour 2', 0.5, null, '$undefined')]))));
  const r = d.find('Harbour 2', null);
  t('AC7 no effort, cost or time reads as missing', [r.missing.effort, ...['cost_per_task', 'time_per_task'].map((k) => [r.figures[k].value, r.figures[k].missing])], ['not_published', [null, 'not_published'], [null, 'not_published']]);
}

// ---- AC9: a model Desk does not know
{
  const d = desk('2026-11-01'), html = page([...ROWS, score('Codex - Nova 1 (High)', 0.4, 1, 60)]);
  const got = await d.take(archive(NOVEMBER(html)));
  t('AC9 the others are imported and it is named with what is missing', [got.took, linesOf(got).slice(2)], [3, ["Left out Nova 1 (1 result). Desk doesn't know its publisher or its weights (open or closed).", 'To take what was left out, run the command again and add:',
    "  --model 'Nova 1' --publisher '<publisher>' --weights closed (or --weights open --licence '<licence>')"]]);
  t('AC9 and once that is given the same copy is read again for it', [(await d.take(archive(NOVEMBER(html)), { details: [{ model: 'Nova 1', publisher: 'Nova', weights: 'closed' }] })).changed, figures(d.find('Nova 1', 'high'))], [1, [40, 1000000, 60]]);
}

// ---- AC10: whose terms
{
  const d = desk(null), a = archive(NOVEMBER());
  t('AC10 with no terms or credit recorded it is refused, naming both', (await d.take(a)).why, 'no usage terms (--terms) or attribution (--attribution) are recorded for these scores, and none was given');
  t('AC10 and with one given it names the other', (await d.take(a, { terms: 'Example terms' })).why, 'no attribution (--attribution) is recorded for these scores, and none was given');
  t('AC10 before anything is asked of the archive', a.asked, []);
}
{
  const d = desk('2026-12-23', undefined, { rights_until: '2026-12-27' }), on = (days, more) => takeArchive(d.owner, more, { ...archive(NOVEMBER()).options, clock: () => NOW + days * DAY });
  t('AC10 terms that have ended refuse it too', (await on(2)).why, 'the usage terms ended on 27 December 2026. Give the ones now in force with --terms');
  t('and new ones given with an older copy are those the next look goes by', [(await on(2, { terms: 'New terms' })).status, (await on(9)).status], ['taken', 'current']);
}

// ---- AC12: once a week
{
  const d = desk('2026-11-01'), at = (now, a = archive(NOVEMBER())) => ({ ...a.options, clock: () => now });
  const down = archive({}, () => answer(403));
  t('AC12 the first look is due, and one that does not complete waits for the next day', [(await takeWeekly(at(NOW, down))).status, await takeWeekly(at(NOW + 60_000, down)), archiveDue(NOW + DAY)], ['incomplete', null, true]);
  t('AC12 one that completes', (await takeWeekly(at(NOW + DAY))).status, 'taken');
  t('AC12 is not made again within a week, and is once that has passed', [archiveDue(NOW + 2 * DAY), await takeWeekly(at(NOW + 7 * DAY)), (await takeWeekly(at(NOW + 8 * DAY + 1))).status], [false, null, 'current']);
  // The promises check's row: late once no look has been made for longer than its window, whatever else is written there.
  const row = (gaps) => { const [r] = check([FLOWS.find((f) => f.id === 'models-archive')], { dirs: {}, row: () => 'supervisor', live: { archiveGaps: () => gaps } }, NOW); return [r.state, r.why]; };
  const looked = (days) => utimesSync(archiveStamp(d.owner), new Date(NOW - days * DAY), new Date(NOW - days * DAY));
  looked(7);
  t('a look within the week keeps the promise', row(archiveGaps())[0], 'ok');
  looked(9);
  refreshScores(d.owner, JSON.stringify([{ harness: 'Claude Code', model: 'Glint 3', effort: 'high', score: 49, usd: 2, flag: false, min: 20 }]), { date: '2026-11-02' }, { now: NOW });
  t('none for nine days breaks it, though the Models data was written since', row(archiveGaps()), ['late', "Common Crawl's archive has not been looked in since 2026-12-17T14:24:00.000Z"]);
  const bare = desk('2026-11-01');
  t('as does none ever', row(archiveGaps()), ['never', "Common Crawl's archive has not been looked in"]);
  writeFileSync(join(CONFIG, 'models-owner'), '\n');
  t('none is promised where two owners have data here and none is named', [bare.owner !== d.owner, archiveDue(NOW), archiveGaps()], [true, false, { gaps: [] }]);
  desk(null);
  t('AC12 with no Models data none is due, nor promised', [archiveDue(NOW), archiveGaps()], [false, { gaps: [] }]);
  writeFileSync(join(CONFIG, 'models-owner'), `${d.owner}\n`);
}

// ---- the command line, with a fetch of its own that answers nothing
const STUB = join(T, 'stub.mjs'), CALLS = join(T, 'calls');
writeFileSync(STUB, `import { appendFileSync } from 'node:fs';\nglobalThis.fetch = async (url) => { appendFileSync(${JSON.stringify(CALLS)}, url + '\\n'); return new Response('', { status: 403 }); };\n`);
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'models-archive.mjs');
const run = (...args) => { const r = spawnSync(process.execPath, ['--import', STUB, BIN, ...args], { encoding: 'utf8', cwd: T }); return [r.status, r.stdout.trim(), r.stderr.trim().split('\n')[0]]; };
const DOWN = "The check did not complete: the archive's index answered 403. The archive may hold a copy Desk has not seen. The scores in force are unchanged.";
desk('2026-11-01');
t('a check that did not complete is exit 1', run('take'), [1, '', DOWN]);
t('the weekly run logs it, and does nothing more that day', [run('run'), run('run')], [[0, DOWN, ''], [0, '', '']]);
t('a day, a version, an owner, a word too many and flags on the weekly run are usage errors', [['take', '--date', '2026-11-19'], ['take', '--version', '2'], ['take', '--owner', 'x'], ['take', 'x'], ['run', '--terms', 'x'], []].map((a) => run(...a)[0]), [2, 2, 2, 2, 2, 2]);
t('only the archive was asked', [...new Set(readFileSync(CALLS, 'utf8').trim().split('\n'))], ['https://index.commoncrawl.org/collinfo.json']);

console.log(fails ? `${fails} FAILED` : 'all models archive checks passed');
process.exit(fails ? 1 : 0);
