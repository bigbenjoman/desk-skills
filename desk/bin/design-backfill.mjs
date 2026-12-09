// A design's hand-off on Jira (DS-1352): each unfinished ticket a published design serves gets the
// design's Claude Design link in its Design section and, where its source.json entry names boards, one
// screen per board at the width it was drawn for, attached as design-<FOLDER>@<screen>@<width>.png. A
// ticket naming no boards gets the link and one line naming the design ref instead, and no screens. A
// person picking up the ticket reads the design from Jira, never from the ref store.
// `desk-design migrate` runs it for every folder it publishes and every design ref origin already holds,
// so a repo migrated before this shipped is backfilled from its refs. Nothing is written to a finished
// ticket, to one in another Jira project, or to one that already has what it would get; no attachment is
// ever replaced or deleted. A ticket that cannot be written is named with its reason and link, and the
// repo gets one needs-you item for them all; the folder is deleted all the same once its ref is confirmed.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachName, canonicalUrl, claudeDesignLinks, designSection, gitRaw, renderedScreens, screenFile, sections, ticketScreens, unpackTree } from './desk-design.mjs';
import { andList } from './needs-you-contract.mjs';

const firstLine = (e) => String(e?.message ?? e).split('\n').find((l) => l.trim())?.trim() ?? 'unknown failure';
const jsonAt = (root, spec) => { try { return JSON.parse(gitRaw(root, ['show', spec])); } catch { return null; } };

// The lines a hand-off adds to a Design section.
export const linkLine = (url) => `Claude Design: ${url}`;
export const refLine = (ref, folder) => `Design ref: ${ref} on origin (desk-design fetch ${folder} unpacks it)`;
// Whether a ticket already carries screens of <folder>, whoever attached them.
export const designAttached = (folder, attachments) => (attachments ?? []).some((a) => String(a?.filename ?? '').startsWith(`design-${folder}@`));

// <text> with <lines> added at the end of its Design section, or under a new Design heading (in the
// text's own heading form) before its Out of scope, Decisions or Build on section, else at its end.
export function withDesignLines(text, lines) {
  const body = String(text ?? '').split('\n');
  if (!lines.length) return body.join('\n');
  const secs = sections(text);
  // Each section after the first opens with its heading line: section i's heading is line headingOf(i).
  const headingOf = (i) => secs.slice(0, i).reduce((sum, s) => sum + s.lines.length, 0) + i - 1;
  const at = secs.findIndex((s, i) => i > 0 && /^design\b/i.test(s.name));
  if (at > 0) {
    const filled = secs[at].lines.filter((l) => l.text.trim()).pop();
    body.splice(filled ? filled.n : headingOf(at) + 1, 0, ...lines);
    return body.join('\n');
  }
  const wiki = body.some((l) => /^\s*h[1-6]\.\s+/i.test(l));
  const block = [wiki ? 'h2. Design' : '## Design', ...lines, ''];
  const next = secs.findIndex((s, i) => i > 0 && /^(?:out of scope|decisions|build on)\b/i.test(s.name));
  if (next > 0) { body.splice(headingOf(next), 0, ...block); return body.join('\n'); }
  while (body.length && !body.at(-1).trim()) body.pop();
  body.push('', ...block.slice(0, -1));
  return body.join('\n');
}

// The repo's one needs-you item for the tickets a run could not write: {text, blocked, why, recommendation,
// ifSilent}, the contract needs-you.mjs ask takes.
export function handoffAsk(failed, repo) {
  const keys = [...new Set(failed.map((f) => f.key))];
  return {
    text: `Put the design hand-off on ${keys.length === 1 ? '1 Jira ticket' : `${keys.length} Jira tickets`} of ${repo} that desk-design migrate could not write: ${failed.map((f) => `${f.key} (${f.why}; its Claude Design link is ${f.url})`).join('; ')}`,
    blocked: `whoever picks up ${andList(keys)} finds no design on the ticket`,
    why: 'desk may not, or could not, write these tickets, and the reason is a setting or a ticket only you can change',
    recommendation: 'settle each reason, then run desk-design migrate --all again, which writes only what each ticket still lacks; or add the link and screens to the ticket by hand',
    ifSilent: 'the designs stay on their design refs, where workers read them, and these tickets carry no hand-off',
  };
}

// Writes the hand-off of each design in <designs> ([{name, ref, tip, copies: [{branch, tree}]}], the
// tip its ref's commit and the copies the branch trees migrate read it from) to each unfinished ticket
// its source.json lists. `ticket(key)` is migrate's ticket state ({state: 'finished' | 'open' | other,
// why}); `jira` is {read(key) -> fields | null, edit(key, description), attach(key, files)}; `perms` is
// config §3 {edit: jira-edit, others: jira-others}; `me` is §1 Jira account id; `projects` the §4 Jira
// project keys a ticket must be in; `renderDir(dir)` renders a design folder at its drawn widths;
// `fileAsk(handoffAsk)` records the needs-you item and returns its line. Screens come from a branch
// copy's tracked renders of the ref's version where they hold every board the ticket names, else from
// rendering the ref's copy, once per design. -> {written, skipped, failed: [{key, folder, url, why}]}
export async function backfill({ root, repo, designs, ticket, jira, perms, me, projects = [], renderDir, fileAsk, say = () => {} }) {
  const out = { written: [], skipped: [], failed: [] };
  if (!designs.length) return out;
  const tmp = mkdtempSync(join(tmpdir(), 'desk-design-backfill-'));
  try {
    for (const d of designs) {
      const source = jsonAt(root, `${d.tip}:source.json`);
      if (!source?.url) { say(`hand-off: ${d.ref} records no Claude Design link (its source.json), so no ticket was written`); continue; }
      const tickets = (Array.isArray(source.tickets) ? source.tickets : []).filter((t) => typeof t?.key === 'string' && t.key);
      const shots = screensOf({ root, d, source, tmp, renderDir });
      for (const t of tickets) await one({ d, source, t, shots });
    }
  } finally { rmSync(tmp, { recursive: true, force: true }); }

  async function one({ d, source, t, shots }) {
    const { key } = t;
    const boards = Array.isArray(t.boards) ? t.boards.filter((b) => typeof b === 'string' && b) : [];
    const skip = (why) => { out.skipped.push({ key, folder: d.name, why }); };
    const fail = (why) => {
      out.failed.push({ key, folder: d.name, url: source.url, why });
      say(`hand-off: not written to ${key} (${why}); its Claude Design link is ${source.url}`);
    };
    if (projects.length && !projects.includes(key.replace(/-\d+$/, ''))) {
      skip('another Jira project');
      say(`hand-off: nothing written to ${key}, which is not in this repo's Jira project (${projects.join(', ')})`);
      return;
    }
    let st;
    try { st = ticket(key); } catch (e) { st = { state: 'unknown', why: firstLine(e) }; }
    if (st?.state === 'finished') { skip('finished'); return; }
    if (st?.state !== 'open') { fail(`could not tell whether it is finished: ${st?.why ?? `Jira could not return ${key}`}`); return; }
    const fields = jira.read(key);
    if (!fields) { fail(`Jira could not return ${key}`); return; }
    const text = String(fields.description ?? '');
    const hasLink = (s) => claudeDesignLinks(s).some((u) => canonicalUrl(u) === canonicalUrl(source.url));
    const section = designSection(text) ?? '';
    const want = { link: !hasLink(section), ref: !boards.length && !section.includes(d.ref), screens: boards.length > 0 && !designAttached(d.name, fields.attachment) };
    if (!want.link && !want.ref && !want.screens) { skip('already handed off'); return; }
    if (perms.edit !== 'yes') { fail(`config §3 jira-edit is "${perms.edit ?? 'unset'}"`); return; }
    const who = fields.assignee?.accountId ?? null;
    if ((!me || who !== me) && perms.others !== 'yes') {
      fail(`${who ? `it is assigned to ${fields.assignee.displayName ?? who}` : 'it is unassigned'}, and config §3 jira-others is "${perms.others ?? 'unset'}"`);
      return;
    }
    const wrote = [];
    try {
      if (want.link || want.ref) {
        jira.edit(key, withDesignLines(text, [...(want.link ? [linkLine(source.url)] : []), ...(want.ref ? [refLine(d.ref, d.name)] : [])]));
        const back = designSection(String(jira.read(key)?.description ?? '')) ?? '';
        if (want.link && !hasLink(back)) throw new Error(`written, but its Design section reads back without ${source.url}`);
        if (want.ref && !back.includes(d.ref)) throw new Error(`written, but its Design section reads back without ${d.ref}`);
        if (want.link) wrote.push('the Claude Design link');
        if (want.ref) wrote.push(`a line naming ${d.ref}`);
      }
      if (want.screens) {
        const p = await shots(key, boards);
        if (p.why) throw new Error(p.why);
        const stage = mkdtempSync(join(tmp, 'attach-'));
        const files = p.shots.map((s) => { const f = join(stage, attachName(d.name, s)); copyFileSync(screenFile(p.dir, s), f); return f; });
        jira.attach(key, files);
        if (!designAttached(d.name, jira.read(key)?.attachment)) throw new Error(`attached, but ${key} reads back with no design-${d.name}@ screen`);
        wrote.push(`${files.length} screen${files.length === 1 ? '' : 's'} (${p.from})`);
      }
    } catch (e) {
      fail(`${firstLine(e)}${wrote.length ? `; ${andList(wrote)} went on before it` : ''}`);
      return;
    }
    out.written.push({ key, folder: d.name, wrote });
    say(`hand-off: ${key} got ${andList(wrote)} from ${d.ref}`);
  }

  if (out.failed.length && fileAsk) {
    try { say(fileAsk(handoffAsk(out.failed, repo))); } catch (e) { say(`needs-you: the item for the tickets not written was not recorded (${firstLine(e)})`); }
  }
  return out;
}

// A design's screens for a ticket's boards: (key, boards) -> {dir, shots, from} | {why}. A branch copy's
// tracked renders of the ref's version come first, where they hold every board the ticket names that
// the design has; else the ref's copy is rendered, once.
function screensOf({ root, d, source, tmp, renderDir }) {
  let tracked, rendered;
  const covers = (shots, boards) => boards.every((b) => !(source.boards ?? []).some((x) => x?.name === b) || shots.some((s) => s.board === b));
  const trackedDir = () => {
    if (tracked !== undefined) return tracked;
    tracked = null;
    const c = (d.copies ?? []).find((x) => String(jsonAt(root, `${x.tree}:screens/screens.json`)?.version) === String(source.version));
    if (c) { try { const at = join(tmp, `${d.name}-tracked`); unpackTree(root, c.tree, at); tracked = at; } catch { tracked = null; } }
    return tracked;
  };
  const renderedDir = async () => {
    if (rendered !== undefined) return rendered;
    const at = join(tmp, `${d.name}-ref`);
    try { unpackTree(root, d.tip, at); await renderDir(at); rendered = { dir: at }; } catch (e) { rendered = { why: firstLine(e) }; }
    return rendered;
  };
  return async (key, boards) => {
    const tr = trackedDir();
    if (tr) {
      const shots = ticketScreens(source, key, renderedScreens(tr));
      if (shots.length && covers(shots, boards)) return { dir: tr, shots, from: 'tracked' };
    }
    const r = await renderedDir();
    if (r.why) return { why: `its screens could not be rendered (${r.why})` };
    const shots = ticketScreens(source, key, renderedScreens(r.dir));
    return shots.length ? { dir: r.dir, shots, from: 'rendered' } : { why: `no rendered screen is of its boards (${boards.join(', ')})` };
  };
}
