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
// (triage-rules.mjs) is logged, and a rule that settled the ticket wins.
//
// `run` writes $DESK_STATE/triage/<TICKET>.semantic.json (a pending path during triage).
// `--kept` is a kept record's run (inputs unchanged): where
// that triage asked the checker it asks nothing, and the record keeps those answers; a record made with
// the checker off is asked now.
import { readFileSync, realpathSync, writeFileSync, mkdirSync } from 'node:fs';
import { cutText } from './cut-text.mjs';
import { execFileSync, spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { isNone, parseCommandItem } from './config-schema.mjs';
import { rulesPath, statePath } from './batch-state.mjs';
import { deskJira, JIRA_TIMEOUT_MS, ticketText } from './ticket-text.mjs';
import { startLog } from './triage-log.mjs';
import { triageCall, triageRoute } from './triage-route.mjs';

export const VERSION = 1;
export const KINDS = Object.freeze(['scope', 'prior-art']);
export const VERDICTS = Object.freeze(['pass', 'fail', 'unsure']);
const ROW = 'config §4 Triage semantic checker';

// What each kind asks, sent in the request so every implementation asks the same question.
export const QUESTIONS = Object.freeze({
  scope: 'Does the ticket\'s scope match the code? pass: the files, commands and behaviour it names exist as it describes them, or are plainly the new work it asks for, so it can be built as written. fail: it describes code that is not as it says (a named file, function, command or behaviour is missing or different), so its scope needs correcting before work starts.',
  'prior-art': 'Does the ticket repeat earlier work? pass: nothing on the base or in its history already does what it asks. fail: a commit, a merged pull request or existing code already does what it asks, in whole or in part.',
});

// The row's checker: null when it is off (unset, `off`, `none` or a TODO), else {dir, cmd}.
export function checkerOf(raw) {
  const v = String(raw ?? '').trim();
  if (!v || /^off$/i.test(v) || isNone(v) || /^todo\b/i.test(v)) return null;
  return parseCommandItem(v);
}

export function requestFor({ ticket, kind, text, repo }) {
  return { version: VERSION, ticket, kind, question: QUESTIONS[kind], text, repo };
}

export const semanticPrompt = (request) => `Read-only semantic check. Read code on the requested base. Return only JSON with verdict (pass, fail or unsure), evidence (array of strings), confidence (0 to 1). Do not edit files or delegate.\n${JSON.stringify(request)}`;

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
// Only stderr's tail is kept, and the last line quoted in an error is cut to ERR_LINE characters, so a
// command flooding stderr neither grows this process nor floods triage's own output.
const ERR_TAIL = 64 << 10;
export const ERR_LINE = 500;

// Runs `cmd` in `cwd` with `request` on stdin. -> {stdout} on exit 0 ({stdout: null, tooBig: true} for
// a reply over MAX_REPLY bytes), else {error}. A command past `timeoutMs` is stopped with its whole
// process group, and 2 seconds later the answer is given whatever still holds its pipes open (a helper it
// started in a group of its own).
export function askChecker(cmd, request, { cwd = process.cwd(), timeoutMs = 300_000, env = process.env } = {}) {
  return new Promise((done) => {
    let child;
    try { child = spawn('/bin/sh', ['-c', cmd], { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch (e) { done({ error: `it could not start (${e.message})` }); return; }
    const out = [];
    const err = [];
    let size = 0;
    let timedOut = false;
    let over = false;
    let grace = null;
    const kill = (sig) => { try { process.kill(-child.pid, sig); } catch { /* already gone */ } };
    const finish = (r) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      clearTimeout(grace);
      for (const s of [child.stdin, child.stdout, child.stderr]) s?.destroy();
      child.unref();
      done(r);
    };
    const late = () => ({ error: `it passed its timeout of ${Math.round(timeoutMs / 1000)}s` });
    const timer = setTimeout(() => {
      timedOut = true;
      kill('SIGTERM');
      grace = setTimeout(() => { kill('SIGKILL'); finish(late()); }, 2000);
    }, timeoutMs);
    child.stdout.on('data', (b) => { size += b.length; if (size <= MAX_REPLY) out.push(b); });
    let errSize = 0;
    child.stderr.on('data', (b) => {
      err.push(b);
      errSize += b.length;
      while (errSize - err[0].length >= ERR_TAIL) errSize -= err.shift().length;
    });
    child.stdin.on('error', () => { /* a command that never reads its request */ });
    child.on('error', (e) => finish({ error: `it could not start (${e.message})` }));
    child.on('close', (code, signal) => {
      const tail = Buffer.concat(err).toString('utf8').trim().split('\n').pop();
      const last = tail.length > ERR_LINE ? `${cutText(tail, ERR_LINE)}…` : tail;
      if (timedOut) finish(late());
      else if (code !== 0) finish({ error: `it exited ${code ?? signal}${last ? `: ${last}` : ''}` });
      else if (size > MAX_REPLY) finish({ stdout: null, tooBig: true });
      else finish({ stdout: Buffer.concat(out).toString('utf8') });
    });
    child.stdin.end(`${JSON.stringify(request)}\n`);
  });
}

// The rules record's verdict against what a checker verdict implies: `pass` would admit a ticket here as
// written, which a rule that routes, refuses or holds it contradicts. A `fail` stops it too, and
// `unsure`, or no rule verdict, contradicts nothing. `settles` says whether the rule acted (config §3b
// "Triage rules first" `on`, at an admission); otherwise the model triages the ticket. -> the
// disagreement, or null.
export function disagreement(kind, reply, rules) {
  if (!reply || reply.verdict !== 'pass' || !rules?.verdict) return null;
  return { kind, checker: reply.verdict, rule: rules.verdict, why: rules.why ?? null, settles: rules.settles === true };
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

// Asks each question of `checker` ({dir, cmd}) and compares each verdict with `rules` (the rules
// record, or null). -> { checker: 'on', results: [{kind, verdict, evidence, confidence} | {kind,
// verdict: null, why}], failures, disagreements }, and one log line per result in `lines`.
export async function semanticChecks({ key, checker, text, repo, rules, cwd, timeoutMs, ask = askChecker }) {
  const lines = [];
  const results = await Promise.all(KINDS.map(async (kind) => {
    const got = await ask(checker.cmd, requestFor({ ticket: key, kind, text, repo }), { cwd: resolve(cwd, checker.dir), timeoutMs });
    if (got.error) return { kind, verdict: null, failed: true, why: `the checker failed: ${got.error}` };
    const p = got.tooBig ? { why: `it is over ${MAX_REPLY} bytes` } : parseReply(got.stdout);
    if (p.why) return { kind, verdict: null, why: `no verdict: the reply does not match the reply schema (${p.why})` };
    return { kind, ...p.reply };
  }));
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
      lines.push(`[semantic] ${key}  ${r.kind}: the checker says ${d.checker}, which disagrees with rule ${d.rule}${d.why ? ` (${d.why})` : ''}: ${d.settles ? 'the code rule wins' : 'the rule did not settle it, so the model triages it'}`);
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

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();

if (isMain) {
  const [cmd, key, ...rest] = process.argv.slice(2);
  const at = rest.indexOf('--base');
  const base = at >= 0 ? rest[at + 1] : null;
  if (!key || !['run', 'prompt', 'text'].includes(cmd) || (cmd === 'run' && !base)) {
    console.error('usage: triage-checker.mjs run <TICKET> --base <ref> [--kept] [--pending] | prompt <TICKET> [--pending] | text <TICKET>');
    process.exit(2);
  }
  const state = E.stateDir();
  const pending = rest.includes('--pending');
  const out = pending ? join(state, 'triage', `${key}.semantic.pending.json`) : semanticPath(state, key);
  // Neither ends with process.exit: triage.sh reads both through a pipe, whose write is asynchronous on
  // macOS, so an exit at once would cut a long ticket short with status 0.
  if (cmd === 'text') process.stdout.write(readTicket(key, { parentContext: true }));
  else if (cmd === 'prompt') process.stdout.write(promptSection(readJson(out)));
  else await run({ key, base, rest, state, pending, out });
}

async function run({ key, base, rest, state, pending, out }) {
  let raw = null;
  try { raw = E.configValue('triage-semantic-checker'); } catch { /* unread: off */ }
  const checker = checkerOf(raw);
  const rulesFile = rulesPath(state, key);
  const rules = readJson(rulesFile);
  if (rules?.settles) process.exit(0);
  let result;
  if (!checker) {
    console.log(`[semantic] ${key}  checks skipped: ${ROW} is off, so triage runs on the code rules`);
    result = { checker: 'off', results: [], failures: [], disagreements: [] };
  } else if (rest.includes('--kept') && (readJson(join(state, 'triage', `${key}.earlier.json`)) ?? readJson(statePath(state, 'triage', key)))?.semantic?.checker === 'on') {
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
      const ask = async (_cmd, request, { timeoutMs }) => {
        try {
          calls += 1;
          const stdout = await triageCall(route, semanticPrompt(request), timeoutMs / 1000);
          return Buffer.byteLength(stdout) > MAX_REPLY ? { tooBig: true } : { stdout };
        } catch (e) {
          if (e.usageLimit) limit ??= e;
          return { error: e.message };
        }
      };
      const r = await semanticChecks({ key, checker, text, rules, cwd: process.cwd(), ask,
        repo: { name, root: process.cwd(), base },
        timeoutMs: (secs > 0 ? secs : 300) * 1000 });
      for (const l of r.lines) console.log(l);
      result = r.result;
      if (pending) writeFileSync(join(state, 'triage', `${key}.semantic.calls`), String(calls));
      if (limit) {
        console.error(`USAGE LIMIT: ${key} ${limit.message}`);
        process.exit(3);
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
