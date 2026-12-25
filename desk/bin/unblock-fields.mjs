// The unblock pass's repair of a Jira ticket whose description repeats a field desk may tidy
// (jira-field-repairs.mjs REPAIRABLE_FIELD_LINES): a Status, Priority or Size line that only copies the
// field, or a design hand-off line written twice. desk-jira refuses to send such a description, so every
// later write to the ticket stops on it. The copies go, the last of a repeated line stays, and a comment on
// the ticket says what went. A repeat that another line keeps desk from repairing is said once in the ledger.
//
//   fieldRepairs({ slug, mine, refused, past, now, dir, jira }) -> { records, todo }, as unblock-acts.mjs has them
//
// Looked at are the tickets of the repo's batches `mine` that wait for a worker, and the free slot's
// `refused` candidates. Jira is asked at most every LOOK_EVERY_MS which of them changed, and at most READS
// changed ones are read a step. <repo state>/unblock-fields.json keeps { at, read: { <key>: <its Jira
// updated time when read> }, found: [<key>], held: { <key>: <why its repeat stays> } }.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RESTING } from './batch-state.mjs';
import { priorityOf } from './candidates.mjs';
import * as E from './desk-env.mjs';
import { jiraProjects } from './design-refs.mjs';
import { writeJsonAtomic } from './dir-lock.mjs';
import { ownWords, repairComment, repairDuplicateFieldLines, stillHeld, writeRefusal } from './jira-field-repairs.mjs';
import { jiraSearch, keySearch } from './jira-search.mjs';
import { jiraWriter } from './jira-writer.mjs';
import { projectOf } from './link-requests.mjs';
import { andList } from './needs-you-contract.mjs';
import { entry as ledgerEntry, print as inputsOf } from './unblock-entry.mjs';
import { triesOf } from './unblock-ledger.mjs';

export const LOOK_EVERY_MS = 15 * 60 * 1000;
export const READS = 15;
// What every line desk-jira may refuse holds. Only a description with one is given to it to check.
const MAYBE = /status|priority|size|p[0-4]/i;

// What desk may write in repo `slug`, or null where it may not write to its Jira at all.
function rulesOf(slug) {
  const row = (id) => { try { return E.repoConfigValue(slug, id); } catch { return null; } };
  const perm = (id) => { try { return E.repoPermissionOrUnset(slug, id); } catch { return null; } };
  const projects = jiraProjects(row('jira-project'));
  if (!/^jira\b/i.test(String(row('tracker') ?? '').trim()) || !projects.length || perm('jira-edit') !== 'yes' || perm('jira-comment') !== 'yes') return null;
  const { field, order } = priorityOf(E.repoConfigValues(slug, 'jira-priority'));
  return {
    projects, me: E.personOf(row('jira-account-id')), perms: { edit: 'yes', others: perm('jira-others') },
    ids: { sizeField: /customfield_\d+/.exec(String(row('jira-size-field') ?? ''))?.[0] ?? null, priorityField: field, priorities: order },
  };
}

// The repair of the ticket with these Jira `fields`, as repairDuplicateFieldLines gives it, or { held: why }
// where another line keeps its repeat in, or null where there is none or the ticket is not desk's to write.
function repairOf(fields, { ids, perms, me }, jira) {
  const text = String(fields?.description ?? '');
  const facts = MAYBE.test(text) ? jira.facts(text) : [];
  const own = ownWords(text, facts, fields, ids), r = repairDuplicateFieldLines(text, facts);
  if (r.pending <= own.length || writeRefusal(fields, { perms, me })) return null;
  if (own.length) return { held: `desk-jira sends no description holding ${andList(own.map((l) => JSON.stringify(l.trim())))}, which is the ticket's own words` };
  if (r.blocked.length) return { held: `its Design section also repeats ${andList(r.blocked)}, which desk may not tidy` };
  return r;
}

// The keys now known to need a repair, and why each held one gets none, looked for again where one is due.
function look({ keys, rules, now, file, jira, search }) {
  let seen = {};
  try { seen = JSON.parse(readFileSync(file, 'utf8')) ?? {}; } catch { /* none kept yet */ }
  const had = new Set(Array.isArray(seen.found) ? seen.found : []), read = { ...seen.read }, held = { ...seen.held };
  const known = () => ({ found: keys.filter((k) => had.has(k)), held: keys.filter((k) => held[k]).map((key) => ({ key, why: held[key] })) });
  if (now - Date.parse(seen.at ?? '') < LOOK_EVERY_MS) return known();
  const got = keys.length ? keySearch(keys, search) : { ok: true, issues: new Map() };
  const changed = got.ok ? keys.filter((k) => got.issues.has(k) && read[k] !== got.issues.get(k).fields?.updated) : [];
  for (const k of changed.slice(0, READS)) { // cut-ok: a list
    const fields = jira.read(k);
    let r;
    try { r = fields && repairOf(fields, rules, jira); } catch { continue; /* looked at again next time */ }
    if (!fields) continue;
    read[k] = got.issues.get(k).fields?.updated;
    had.delete(k); delete held[k];
    if (r?.held) held[k] = r.held; else if (r) had.add(k);
  }
  const of = (k) => !got.ok || keys.includes(k), only = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => of(k)));
  // More changed than one step reads: the next step goes on.
  const at = changed.length > READS ? null : new Date(now).toISOString();
  writeJsonAtomic(file, { at, read: only(read), found: [...had].filter(of), held: only(held) });
  return known();
}

// Repairs ticket `key`, read afresh: -> its result, or null where it needs none any more.
function repair(key, rules, jira) {
  const fields = jira.read(key);
  if (!fields) throw new Error(`Jira could not return ${key}`);
  const r = repairOf(fields, rules, jira);
  if (!r || r.held) return null;
  const note = repairComment('unblock pass', r.removed);
  // desk-jira edit can fail after its write landed, so the ticket says whether it did.
  let failed = null;
  try { jira.edit(key, r.text); } catch (e) { failed = e; }
  const now = jira.read(key);
  if (!now) throw new Error(`${failed ? `${failed.message}, and ` : ''}Jira could not return ${key} after the edit; if the lines this comment names are gone from its description, post it by hand: ${note}`);
  if (stillHeld(String(now.description ?? ''), r.text, r.removed)) throw failed ?? new Error('written, but its description reads back with the lines still in it');
  try { jira.comment(key, note); } catch (e) { throw new Error(`its description was repaired, but ${e.message}, so post this on it by hand: ${note}`); }
  return { result: 'cleared', detail: `${note.replace(/^unblock pass: /, '')}, and said so in a comment` };
}

export function fieldRepairs({ slug, mine, refused = [], past, now, dir, jira = jiraWriter, search = (jql, max) => jiraSearch({}, jql, max, ['updated']) }) {
  const rules = rulesOf(slug);
  if (!rules) return { records: [], todo: [] };
  const waiting = mine.flatMap((b) => Object.values(b.q?.tickets ?? {}).filter((t) => RESTING.has(t?.state)).map((t) => ({ key: t.key, batch: b.batch ?? null })));
  const at = new Map([...refused.map((key) => ({ key, batch: null })), ...waiting].filter((x) => rules.projects.includes(projectOf(x.key))).map((x) => [x.key, x.batch]));
  const { found, held } = look({ keys: [...at.keys()], rules, now, file: join(dir, 'unblock-fields.json'), jira, search });
  const line = (key, id, inputs) => ledgerEntry({ root: `${id}:${slug}:${key}`, kind: 'field', key, batch: at.get(key), action: `remove the repeated field lines from ${key}'s description`, inputs });
  const todo = found.flatMap((key) => {
    const tries = triesOf(past, `field:${slug}:${key}`, now);
    if (tries == null) return [];
    return [{
      entries: [line(key, 'field', inputsOf('field', key, tries))],
      run: (es) => { const did = repair(key, rules, jira); return did ? es.map((e) => ({ ...e, ...did })) : []; },
    }];
  });
  // Under a root of its own, so the repair is not put off a day once the other line is gone.
  return { records: held.map(({ key, why }) => ({ ...line(key, 'field-held', inputsOf('field-held', key, why)), result: 'failed', detail: why })), todo };
}
