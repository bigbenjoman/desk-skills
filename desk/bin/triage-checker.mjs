#!/usr/bin/env node
// Triage's semantic checks: whether a ticket's scope matches the code, and whether it repeats earlier
// work. Config §4 "Triage semantic checker" enables these checks (off by default). The questions run
// on the same fixed coding route as triage, including for existing command-valued settings.
//
//   triage-checker.mjs run <TICKET> --base <ref> [--kept]   ask each question, log, write the result
//   triage-checker.mjs prompt <TICKET>                       the answers as a section of triage's prompt
//
// Each question has one request object and one reply:
//   request  {"version": 1, "ticket", "kind": "scope" | "prior-art", "question", "text": the ticket's
//            text and comments, "repo": {"name": owner/name, "root", "base": the ref to read code on}}
//   reply    {"verdict": "pass" | "fail" | "unsure", "evidence": [strings], "confidence": 0 to 1}
// A reply that does not match, is over 1 MiB, or fails its timeout (DESK_TRIAGE_CHECKER_TIMEOUT_S,
// default 300 seconds) leaves triage unfinished. Nothing here settles a ticket: a verdict that disagrees with the code rules'
// (triage-rules.mjs) is logged, and a ticket a rule settled is asked nothing.
//
// The admission-model lever (admission-model.mjs) may add Codex, on the reviews subscription: beside the
// coding route's answer, each pair recorded, or in place of it. An added call that fails is said and never
// leaves triage unfinished.
//
// `run` writes $DESK_STATE/triage/<TICKET>.semantic.json (a pending path during triage).
// `--kept` is a kept record's run (inputs unchanged): where
// that triage asked the checker it asks nothing, and the record keeps those answers; a record made with
// the checker off is asked now.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { cutText } from './cut-text.mjs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { isMain } from './is-main.mjs';
import * as E from './desk-env.mjs';
import { isNone } from './config-schema.mjs';
import { rulesPath, statePath, triageAsidePath } from './batch-state.mjs';
import { admissionMode, recordPair } from './admission-model.mjs';
import { KINDS, QUESTIONS, VERDICTS, requestFor, semanticPrompt } from './semantic-question.mjs';
import { deskJira,JIRA_TIMEOUT_MS, ticketText } from './ticket-text.mjs';
import { startLog } from './triage-log.mjs';
import { addedAnswer, triageAnswer, triageRoute } from './triage-route.mjs';

export { QUESTIONS, semanticPrompt };
const ROW = 'config §4 Triage semantic checker';

// Whether the row turns the checks on: not when unset, `off`, `none` or a TODO.
export function checksOn(raw) {
  const v = String(raw ?? '').trim();
  return !!v && !/^off$/i.test(v) && !isNone(v) && !/^todo\b/i.test(v);
}

// -> {reply} for a reply matching the schema, else {why}. Fields beyond the three are ignored.
export function parseReply(raw) {
  let r;
  try { r = JSON.parse(String(raw ?? '').trim()); } catch { return { why: 'it is not JSON' }; }
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { why: 'it is not a JSON object' };
  if (!VERDICTS.includes(r.verdict)) return { why: `verdict ${JSON.stringify(r.verdict)} is not one of ${VERDICTS.join(', ')}` };
  if (!Array.isArray(r.evidence) || !r.evidence.every((x) => typeof x === 'string')) return { why: 'evidence is not a list of strings' };
  if (typeof r.confidence !== 'number' || !(r.confidence >= 0 && r.confidence <= 1)) return { why: 'confidence is not a number from 0 to 1' };
  return { reply: { verdict: r.verdict, evidence: r.evidence.map((x) => x.trim()).filter(Boolean), confidence: r.confidence } };
}

export const MAX_REPLY = 1 << 20;

// The rules record's verdict against what a checker verdict implies: `pass` would admit a ticket here as
// written, which a rule that routes, refuses or holds it contradicts. A `fail` stops it too, and
// `unsure`, or no rule verdict, contradicts nothing. The rule only recorded its verdict: a ticket a rule
// settled is asked nothing. -> the disagreement, or null.
export function disagreement(kind, reply, rules) {
  if (!reply || reply.verdict !== 'pass' || !rules?.verdict) return null;
  return { kind, checker: reply.verdict, rule: rules.verdict, why: rules.why ?? null };
}

// GitHub issue `n` as text: its title, state, people, labels, body and comments, or '' with neither a
// title nor a body. Read as JSON, since `gh issue view --comments` prints only the comments when its
// output is not a terminal.
function issueText(n) {
  const i = JSON.parse(execFileSync('gh', ['issue', 'view', n, '--repo', E.ghRepo(), '--json', 'title,state,author,assignees,labels,body,comments'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: JIRA_TIMEOUT_MS, maxBuffer: 64 << 20 }));
  const title = String(i.title ?? '').trim();
  const body = String(i.body ?? '').trim();
  if (!title && !body) return '';
  const names = (list, field) => (list ?? []).map((x) => x?.[field]).filter(Boolean).join(', ') || 'none';
  const comments = (i.comments ?? []).map((c) => `${c.author?.login ?? 'unknown'} (${c.createdAt ?? 'no date'}):\n${c.body ?? ''}`);
  return [`# ${title}`,
    `state: ${String(i.state ?? 'unknown').toLowerCase()}\nauthor: ${i.author?.login ?? 'unknown'}\nassignees: ${names(i.assignees, 'login')}\nlabels: ${names(i.labels, 'name')}`,
    body, `## Comments\n\n${comments.join('\n\n') || 'none'}`].filter(Boolean).join('\n\n');
}

// The ticket's text and comments: a GitHub issue's from gh, else as ticket-text.mjs reads them (the
// tracker's description and comments, or the ticket file). It is the model's only copy, so an empty one
// throws rather than being triaged from nothing.
function readTicket(key, opts) {
  const text = textOf(key, opts);
  if (!text.trim()) throw new Error(`${key} has no text to triage`);
  return text;
}
function textOf(key, { parentContext = false } = {}) {
  const kind = E.ticketKind(key);
  if (!kind.ok) throw new Error(kind.error ?? `${key} is not a ticket id`);
  if (kind.kind === 'issue') return issueText(key.replace(/^issue-/, ''));
  const text = ticketText(E.stateDir(), key, deskJira);
  if (!parentContext || kind.kind !== 'tracker') return text;
  const parent = /^parent\s*:\s*([A-Z][A-Z0-9]*-\d+)\s+\(/m.exec(text.split('\n\n', 1)[0])?.[1];
  if (!parent || parent === key) return text;
  const got = deskJira(['get', parent]);
  return `${text}\n\n## Parent ${parent} (context only, the ticket's own criteria define scope)\n${got.ok ? got.out : '(parent could not be read)'}`;
}

const readJson = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
export const semanticPath = (state, key) => join(state, 'triage', `${key}.semantic.json`);

// Asks each question with `ask(request)` (-> {stdout, by}, `by` what answered it (triage-route.mjs
// triageAnswer), {tooBig: true} for a reply over MAX_REPLY bytes, or
// {error}) and compares each verdict with `rules` (the rules record, or null). -> { checker: 'on', results: [{kind, verdict, evidence, confidence, by} | {kind,
// verdict: null, why}], failures, disagreements }, and one log line per result in `lines`.
// `added` ({ mode, ask }) is the admission-model lever's Codex call. At `paired` the result keeps Codex's
// own as `codex`; at `codex` Codex's is the result, and where it gives no verdict `ask`'s is, with
// `fallback` saying why.
export async function semanticChecks({ key, text, repo, rules, ask, added = null }) {
  const lines = [];
  const reply = async (askOne, request) => {
    const got = await askOne(request);
    if (got.error) return { verdict: null, failed: true, why: `the checker failed: ${got.error}` };
    const p = got.tooBig ? { why: `it is over ${MAX_REPLY} bytes` } : parseReply(got.stdout);
    if (p.why) return { verdict: null, why: `no verdict: the reply does not match the reply schema (${p.why})`, ...(got.by ? { by: got.by } : {}) };
    return { ...p.reply, ...(got.by ? { by: got.by } : {}) };
  };
  const answer = async (kind) => {
    const request = requestFor({ ticket: key, kind, text, repo });
    const codex = async () => { const { failed, ...r } = await reply(added.ask, request); return r; };
    if (added?.mode === 'codex') {
      const c = await codex();
      if (c.verdict) return { kind, ...c };
      lines.push(`[semantic] ${key}  ${kind}: Codex gave no verdict, so the configured model is asked: ${c.why}`);
      return { kind, ...await reply(ask, request), fallback: c.why };
    }
    const r = { kind, ...await reply(ask, request) };
    if (added?.mode === 'paired' && r.verdict) {
      r.codex = await codex();
      lines.push(`[semantic] ${key}  ${kind}: Codex, beside it: ${r.codex.verdict ?? r.codex.why}`);
    }
    return r;
  };
  // One at a time: a call checks its route synchronously before it starts, which would hold up another
  // call's startup check (codex-exec.mjs groupExec) until it failed and shut the login.
  const results = [];
  for (const kind of KINDS) results.push(await answer(kind));
  const disagreements = [];
  for (const r of results) {
    if (r.verdict === null) {
      lines.push(`[semantic] ${key}  ${r.kind}: ${r.why}`);
      continue;
    }
    lines.push(`[semantic] ${key}  ${r.kind}: ${r.verdict} (confidence ${r.confidence})`);
    const d = disagreement(r.kind, r, rules);
    if (d) {
      disagreements.push(d);
      lines.push(`[semantic] ${key}  ${r.kind}: the checker says ${d.checker}, which disagrees with rule ${d.rule}${d.why ? ` (${d.why})` : ''}: the rule did not settle it, so the model triages it`);
    }
  }
  const failures = results.filter((r) => r.failed).map((r) => ({ kind: r.kind, why: r.why }));
  return { result: { checker: 'on', results: results.map(({ failed, ...r }) => r), failures, disagreements }, lines };
}

// The prompt carries at most PROMPT_EVIDENCE items of evidence per answer, each cut at
// PROMPT_EVIDENCE_CHARS: triage passes its prompt as one argument, which the OS caps (128 KiB on Linux),
// and a reply may be up to MAX_REPLY. The semantic record keeps every reply whole.
export const PROMPT_EVIDENCE = 8;
export const PROMPT_EVIDENCE_CHARS = 400;
const clip = (s) => (s.length > PROMPT_EVIDENCE_CHARS ? `${cutText(s, PROMPT_EVIDENCE_CHARS)}… (cut)` : s).replace(/\s*\n\s*/g, ' ');

// The checker's verdicts as a section of triage's prompt, or '' with none.
export function promptSection(sem) {
  const got = (sem?.results ?? []).filter((r) => r.verdict);
  if (!got.length) return '';
  const evidence = (ev = []) => {
    const lines = ev.slice(0, PROMPT_EVIDENCE).map((e) => `  - ${clip(e)}`);
    if (ev.length > PROMPT_EVIDENCE) lines.push(`  - (${ev.length - PROMPT_EVIDENCE} more in the semantic record)`);
    return lines.length ? `\n${lines.join('\n')}` : '';
  };
  const each = got.map((r) => `- ${r.kind}: ${r.verdict} (confidence ${r.confidence})${evidence(r.evidence)}`);
  return `**A semantic checker's answers** (${ROW}): advice, not a rule. Check each against the code before you rely on it, and where you find it wrong, say so in \`lane_reason\` or \`prior_art\`.\n\n${each.join('\n')}\n`;
}

// What each subcommand runs, given its ticket, its options and where its answers are kept. Neither text nor
// prompt ends with process.exit: triage.sh reads both through a pipe, whose write is asynchronous on
// macOS, so an exit at once would cut a long ticket short with status 0.
export const SUBCOMMANDS = {
  run,
  prompt({ out }) { process.stdout.write(promptSection(readJson(out))); },
  text({ key }) { process.stdout.write(readTicket(key, { parentContext: true })); },
};
if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, key, ...rest] = process.argv.slice(2);
  const at = rest.indexOf('--base');
  const base = at >= 0 ? rest[at + 1] : null;
  if (!key || !Object.hasOwn(SUBCOMMANDS, cmd) || (cmd === 'run' && !base)) {
    console.error('usage: triage-checker.mjs run <TICKET> --base <ref> [--kept] [--pending] | prompt <TICKET> [--pending] | text <TICKET>');
    process.exit(2);
  }
  const state = E.stateDir();
  const pending = rest.includes('--pending');
  const out = pending ? join(state, 'triage', `${key}.semantic.pending.json`) : semanticPath(state, key);
  await SUBCOMMANDS[cmd]({ key, base, rest, state, pending, out });
}

// Records each check both models were asked, for the lever's evidence. A record that cannot be written
// never stops triage.
// At `codex` an answer of Codex's that was used is recorded alone, so a blocker it missed can be ruled on.
function pairUp(key, results, mode) {
  const side = ({ by, verdict, evidence, confidence, why }) => ({ ...by, verdict, ...(verdict ? { evidence, confidence } : { why }) });
  try {
    const slug = E.repoSlug();
    for (const r of results) {
      if (r.codex) recordPair({ slug, ticket: key, kind: r.kind, configured: side(r), codex: side(r.codex) });
      else if (mode === 'codex' && r.verdict && !r.fallback) recordPair({ slug, ticket: key, kind: r.kind, configured: { verdict: null, why: 'not asked' }, codex: side(r) });
    }
  } catch (e) { console.log(`[semantic] ${key}  the pair was not recorded: ${e.message}`); }
}

async function run({ key, base, rest, state, pending, out }) {
  let raw = null;
  try { raw = E.configValue('triage-semantic-checker'); } catch { /* unread: off */ }
  const rulesFile = rulesPath(state, key);
  const rules = readJson(rulesFile);
  if (rules?.settles) process.exit(0);
  let result;
  if (!checksOn(raw)) {
    console.log(`[semantic] ${key}  checks skipped: ${ROW} is off, so triage runs on the code rules`);
    result = { checker: 'off', results: [], failures: [], disagreements: [] };
  } else if (rest.includes('--kept') && (readJson(triageAsidePath(state, key)) ?? readJson(statePath(state, 'triage', key)))?.semantic?.checker === 'on') {
    console.log(`[semantic] ${key}  inputs unchanged: the checker's answers from its triage are kept`);
    process.exit(0);
  } else {
    let text = null;
    try { text = readTicket(key); } catch (e) {
      const why = String(e?.stderr ?? e?.message ?? e).trim().split('\n').pop();
      console.log(`[semantic] ${key}  the checker was not asked: the ticket's text could not be read (${why})`);
      result = { checker: 'on', results: [], failures: KINDS.map((kind) => ({ kind, why: `the ticket's text could not be read (${why})` })), disagreements: [] };
    }
    if (text !== null) {
      const secs = Number(process.env.DESK_TRIAGE_CHECKER_TIMEOUT_S);
      let name = null;
      try { name = E.ghRepo(); } catch { /* unread: no name */ }
      const route = process.env.DESK_TRIAGE_ROUTE ? JSON.parse(process.env.DESK_TRIAGE_ROUTE) : triageRoute();
      startLog();
      let calls = 0;
      let limit = null;
      let fault = null;
      const timeout = secs > 0 ? secs : 300;
      const sized = ({ message, by }) => (Buffer.byteLength(message) > MAX_REPLY ? { tooBig: true } : { stdout: message, by });
      const ask = async (request) => {
        try {
          calls += 1;
          return sized(await triageAnswer(route, semanticPrompt(request), timeout));
        } catch (e) {
          if (e.usageLimit) limit ??= e;
          if (e.routeFault) fault ??= e;
          return { error: e.message };
        }
      };
      // Codex's own limit or fault is never the coding route's.
      const askCodex = async (request) => {
        try { return sized(await addedAnswer(route, semanticPrompt(request), timeout, () => { calls += 1; })); }
        catch (e) { return { error: e.message }; }
      };
      const { mode, why } = admissionMode();
      if (why) console.log(`[semantic] ${key}  ${mode === 'config' ? 'no added Codex check' : 'the configured model\'s answer is used, Codex\'s recorded beside it'}: ${why}`);
      const r = await semanticChecks({ key, text, rules, ask, added: mode === 'config' ? null : { mode, ask: askCodex }, repo: { name, root: process.cwd(), base } });
      for (const l of r.lines) console.log(l);
      result = r.result;
      if (mode !== 'config') pairUp(key, result.results, mode);
      if (pending) writeFileSync(join(state, 'triage', `${key}.semantic.calls`), String(calls));
      if (limit) {
        console.error(`USAGE LIMIT: ${key} ${limit.message}`);
        process.exit(3);
      }
      if (fault) {
        console.error(`FAIL: triage route: ${fault.message}`);
        process.exit(1);
      }
    }
    if (result.results.length !== KINDS.length || result.results.some((r) => !r.verdict)) {
      console.error(`FAIL: ${key} semantic checks did not return valid verdicts`);
      process.exit(1);
    }
  }
  if (rules) writeFileSync(rulesFile, `${JSON.stringify({ ...rules, semantic: result }, null, 2)}\n`);
  mkdirSync(join(state, 'triage'), { recursive: true });
  writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
}
