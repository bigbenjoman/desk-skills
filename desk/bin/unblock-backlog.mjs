// What the unblock pass does about a free slot whose candidates were all refused (the unblock map's backlog
// root), for the refusals desk can clear:
//   regroom  a ticket refused for missing criteria is admitted by intake.mjs, which writes the criteria triage
//            drafted from the ticket's own words, marked as drafted by desk, and then holds it to every check
//            any admit makes. One a step, as its triage can take ten minutes, and one ticket at most once a day
//   asks     the refused tickets with an open question on a reserved topic (decisions.mjs reservedQuestions),
//            in one needs-you item that recommends the drafts. Nothing is written to those
//
//   backlogActs({ slug, mine, view, past, now, dir }) -> { records, todo }, as unblock-acts.mjs has them
//   refusedKeys(mine) -> the keys of every ticket the last runs that fill a free slot refused
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addAsk, readAsks, removeAsk } from './asks.mjs';
import { clipText } from './cut-text.mjs';
import { reservedQuestions } from './decisions.mjs';
import * as E from './desk-env.mjs';
import { isEpic } from './desk-q-eta.mjs';
import { andList } from './needs-you-contract.mjs';
import { askPutOff, readRegister } from './not-now.mjs';
import { draftedCriteria, noTestableOutcome } from './ticket-fill.mjs';
import { NONE as FREES_NONE, entry as ledgerEntry, print as inputsOf } from './unblock-entry.mjs';
import { triesOf } from './unblock-ledger.mjs';
import { repoRefusals } from './wait-graph.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
// The free-slot listing's flag and ticket lint's finding both say it in these words.
const NO_CRITERIA = /\bno acceptance criteria\b/i;
const OPEN_QUESTIONS = /\bopen question\(s\): /;
// One with a PR open is for the person to adopt, as an admit would start a second, and one whose PRs were not
// read may have one.
const HAS_PR = /\bopen PR\b|\bnot checked (?:for|against)\b/;
// Under the supervisor's limit on a step, with time left for the step's other repairs.
const ADMIT_MS = 14 * 60 * 1000;

export const refusedKeys = (mine) => (repoRefusals(mine)?.reasons ?? []).map((r) => r.key);

// intake.mjs admit on `key` into the repo's standing batch, whichever batch this process is pinned to:
// { ran: false } where another intake holds the lock or a usage limit stopped its triage, as neither refused
// it, else { admitted, wrote, why }, `wrote` whether it wrote the criteria.
function runAdmit(key) {
  const { DESK_DEFAULT_BRANCH: _b, DESK_BATCH: _n, DESK_QUEUE: _q, DESK_AUTOPILOT_STATE: _s, ...env } = process.env;
  const r = spawnSync(process.execPath, [join(HERE, 'intake.mjs'), 'admit', key, '--by', 'unblock', '--draft-criteria', '--assign', 'no', '--json'], { encoding: 'utf8', env, timeout: ADMIT_MS, maxBuffer: 64 << 20 });
  if (r.error?.code === 'ETIMEDOUT') return { admitted: false, why: `its triage ran past ${ADMIT_MS / 60000} minutes and was stopped` };
  const { ok, busy, limited, why = '' } = E.admitResult(r, key);
  if (busy || limited) return { ran: false };
  // The line as the report's JSON quotes it.
  return { admitted: ok, wrote: String(r.stdout).includes('"fill: wrote Acceptance criteria'), why: why.replace(`not admitted ${key}: `, '') };
}

// ---- the batched ask ---------------------------------------------------------------------------

export const ASK_PREFIX = 'Refused for a free slot on a question only you settle:';
const WORDS = 400;
const askOf = (t) => `${t.key}: ${clipText(t.questions.join(' · ').replace(/\s+/g, ' '), WORDS)}`;
const draftOf = (t) => `${t.key}: ${t.drafts.map((c, i) => `AC${i + 1}: ${c}`).join(' · ').replace(/\s+/g, ' ')}`;

// The one needs-you item for refused tickets `asks` ([{ key, questions, drafts }]): { text, contract }.
function batchedAsk(asks) {
  const keys = asks.map((t) => t.key), drafted = asks.filter((t) => t.drafts.length);
  const admit = `/desk-admit ${keys.join(' ')}`;
  return {
    text: `${ASK_PREFIX} ${asks.map(askOf).join('; ')}`,
    contract: {
      blocked: `a worker slot is free and ${andList(keys)} cannot start`,
      why_you: 'each question is on a topic desk never settles (money, legal, production, costly customer copy or a fact only you have), or a criterion wants your own record of it',
      recommendation: `answer each on its ticket, taking the option it recommends where it names one${drafted.length ? `, and take the criteria desk drafted as its Acceptance criteria (${drafted.map(draftOf).join('; ')})` : ''}, then run ${admit}`,
      if_silent: 'nothing is written to these tickets and they stay refused',
    },
  };
}

function askAct({ slug, asks: refused, dir, now }) {
  const had = readAsks(dir).filter((a) => String(a?.text ?? '').startsWith(ASK_PREFIX));
  const reg = had.length ? readRegister(dir, { write: false, now }) : null;
  const off = had.filter((a) => askPutOff(reg, a, now)), names = (a, t) => a.text.includes(askOf(t));
  // A question the person put off is not asked again in a new item, whatever else is refused since.
  const asks = refused.filter((t) => !off.some((a) => names(a, t)));
  // One that already names every question stands.
  if (!asks.length || had.some((a) => asks.every((t) => names(a, t)))) return [];
  const { text, contract } = batchedAsk(asks), keys = asks.map((t) => t.key);
  // One put off stays while it names a ticket the new item does not: removing it would end the put-off.
  const stays = (a) => off.includes(a) && !(a.until ?? []).every((k) => keys.includes(k));
  return [{
    entries: [ledgerEntry({ root: `backlog-asks:${slug}`, kind: 'ask', key: 'refused tickets', action: `ask you in one item to settle what holds ${andList(keys)}, with desk's drafts as the recommendation`, inputs: inputsOf('backlog-asks', text) })],
    run: (es) => {
      const { id } = addAsk(dir, text, now, { until: keys, settles: 'admit', contract });
      for (const a of had) if (a.id !== id && !stays(a)) removeAsk(dir, a.id);
      return es.map((e) => ({ ...e, result: 'raised', detail: `needs-you ask:${id}` }));
    },
  }];
}

// ---- both --------------------------------------------------------------------------------------

export function backlogActs({ slug, mine, view, past, now, dir }) {
  // The map has the root only while a slot is free, and `dead` where the person put it off.
  const root = view?.roots.find((r) => r.id === `backlog:${slug}`);
  if (!root || root.dead) return { records: [], todo: [] };
  const standing = mine.find((b) => b.batch == null);
  const asks = [], bare = [];
  for (const { key, why } of repoRefusals(mine)?.reasons ?? []) {
    const missing = NO_CRITERIA.test(why ?? '');
    if (!missing && !OPEN_QUESTIONS.test(why ?? '')) continue;
    const rec = standing?.triage?.(key) ?? null, questions = rec ? reservedQuestions(rec) : [];
    if (questions.length) asks.push({ key, questions, drafts: draftedCriteria(rec) ?? [] });
    // Admitting an epic starts its batch, which a tidy-up of its text is no reason to do. One with no record
    // yet is refused by the admit.
    else if (missing && !HAS_PR.test(why) && !(rec && (noTestableOutcome(rec) || isEpic({ name: rec.type })))) bare.push(key);
  }
  const due = bare.map((key) => ({ key, id: `regroom:${slug}:${key}` })).map((c) => ({ ...c, tries: triesOf(past, c.id, now) })).find((c) => c.tries != null);
  const regroom = due ? [{
    entries: [ledgerEntry({ root: due.id, kind: 'regroom', key: due.key, action: `write the criteria triage drafts into ${due.key} and admit it`, frees: { startable: [due.key], closes: [] }, inputs: inputsOf('regroom', due.key, due.tries) })],
    run: (es) => {
      const r = runAdmit(due.key);
      if (r.ran === false) return null;
      if (r.admitted) return es.map((e) => ({ ...e, result: 'cleared', detail: r.wrote ? 'its criteria were written and it was admitted' : 'it was admitted' }));
      return es.map((e) => ({ ...e, frees: FREES_NONE, result: 'failed', detail: `${r.wrote ? 'its criteria were written, but ' : ''}it was not admitted: ${clipText(r.why, WORDS)}` }));
    },
  }] : [];
  return { records: [], todo: [...askAct({ slug, asks, dir, now }), ...regroom] };
}
