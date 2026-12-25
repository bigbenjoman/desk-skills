// A design's hand-off on Jira: each unfinished ticket a published design serves gets the
// design's Claude Design link in its Design section and, where its source.json entry names boards, one
// screen per board at the width it was drawn for, attached as design-<FOLDER>@<screen>@<width>.png. A
// ticket naming no boards gets the link and one line naming the design ref instead, and no screens. A
// person picking up the ticket reads the design from Jira, never from the ref store.
// `desk-design migrate` runs it for every folder it publishes and every design ref origin already holds,
// so a repo whose designs are already on refs is backfilled from them. Nothing is written to a finished
// ticket, to one in another Jira project, or to one that already has what it would get (a screen counts by
// its attachment name, so a ticket carrying some of its screens gets only the rest); no attachment is
// ever replaced or deleted. An edit that removes lines is followed by a comment naming them, posted only
// where config §3 jira-comment is yes; otherwise the needs-you item carries its text to post by hand. A
// ticket that cannot be written is named with its reason and link, and the
// repo gets one needs-you item for them all; the folder is deleted all the same once its ref is confirmed.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachName, attachedBy, canonicalUrl, claudeDesignLinks, designSection, gitJson, renderedScreens, sendScreens, ticketScreens, unpackTree, withSectionLines } from './desk-design.mjs';
import { projectOf } from './link-requests.mjs';
import { andList } from './needs-you-contract.mjs';
import { REPAIRABLE_FIELD_LINES, repairDuplicateFieldLines } from './jira-field-repairs.mjs';

const firstLine = (e) => String(e?.message ?? e).split('\n').find((l) => l.trim())?.trim() ?? 'unknown failure';

// The lines a hand-off adds to a Design section.
export const linkLine = (url) => `Claude Design: ${url}`;
export const refLine = (ref, folder) => `Design ref: ${ref} on origin (desk-design fetch ${folder} unpacks it)`;
const repairComment = (removed) => `design hand-off: removed ${removed.length === 1 ? 'a description line that copies a Jira field or repeats a Design line' : 'description lines that copy a Jira field or repeat a Design line'}: ${removed.map((l) => JSON.stringify(l.text.trim())).join(', ')}`;
// Whether a ticket already carries screens of <folder>, whoever attached them.
export const designAttached = (folder, attachments) => (attachments ?? []).some((a) => attachedBy(folder, String(a?.filename ?? '')));

// <text> with <lines> added at the end of its Design section, or under a new `h2. Design` heading
// before its Out of scope, Decisions or Build on section, else at its end. The new heading is always
// wiki: Jira descriptions are read and written as wiki markup (API v2), where `## x` is a numbered list.
export const withDesignLines = (text, lines) => withSectionLines(text, lines, { named: /^design\b/i, heading: 'h2. Design', before: /^(?:out of scope|decisions|build on)\b/i });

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
// why}); `jira` is {read(key) -> fields | null, facts(description) -> the line numbers desk-jira refuses,
// edit(key, description), comment(key, text), attach(key, files)}; `perms` is
// config §3 {edit: jira-edit, others: jira-others, comment: jira-comment}; `me` is §1 Jira account id; `projects` the §4 Jira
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
      const source = gitJson(root, `${d.tip}:source.json`);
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
    // With no project configured, no ticket is known to be this repo's: fail closed, never write.
    if (!projects.length) { fail('config §4 Jira project is unset'); return; }
    if (!projects.includes(projectOf(key))) {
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
    let repair;
    try { repair = repairDuplicateFieldLines(text, jira.facts(text)); } catch (e) { fail(firstLine(e)); return; }
    // What the hand-off still has to add is read from the repaired text: a line under a heading the repair
    // removes is back in the Design section.
    const section = designSection(repair.text) ?? '';
    // Screens: each one the ticket's boards give whose name (attachName) it does not already carry. A
    // ticket carrying some is checked by name. The screens are rendered only after any description edit,
    // so the edit never writes back a description read before a long render.
    const some = boards.length > 0 && designAttached(d.name, fields.attachment);
    const unsent = async () => {
      const p = await shots(key, boards);
      if (p.why || !some) return p;
      const attached = new Set((jira.read(key)?.attachment ?? fields.attachment ?? []).map((a) => String(a?.filename ?? '')));
      return { ...p, shots: p.shots.filter((s) => !attached.has(attachName(d.name, s))) };
    };
    const want = { link: !hasLink(section), ref: !boards.length && !section.includes(d.ref), screens: boards.length > 0 };
    const draft = withDesignLines(repair.text, [...(want.link ? [linkLine(source.url)] : []), ...(want.ref ? [refLine(d.ref, d.name)] : [])]);
    // The description is written when the hand-off adds a line, or when a line it holds is to be removed:
    // one desk-jira would refuse, or a repeated design line. One a blocked repair leaves in counts too, so
    // that ticket is failed below, never skipped.
    const edits = want.link || want.ref || repair.pending > 0;
    let pending = null;
    // Screens are checked before the edit only when there is no edit: a pending one renders after it.
    if (some && !edits) { pending = await unsent(); want.screens = !!pending.why || pending.shots.length > 0; }
    if (!edits && !want.screens) { skip('already handed off'); return; }
    // Past the skip there is something to write, a line or only screens: a repeat desk may not repair stops it all.
    if (repair.blocked.length) { fail(`its Design section repeats ${andList(repair.blocked)}, which is not on the repair allow-list (${REPAIRABLE_FIELD_LINES.join(', ')})`); return; }
    if (perms.edit !== 'yes') { fail(`config §3 jira-edit is "${perms.edit ?? 'unset'}"`); return; }
    const who = fields.assignee?.accountId ?? null;
    if ((!me || who !== me) && perms.others !== 'yes') {
      fail(`${who ? `it is assigned to ${fields.assignee.displayName ?? who}` : 'it is unassigned'}, and config §3 jira-others is "${perms.others ?? 'unset'}"`);
      return;
    }
    const wrote = [];
    const byHand = (note) => `the comment naming the lines removed is not posted, so post it by hand: ${note}`;
    let owed = null, failure = null; // `owed`: the comment config §3 leaves to the person
    try {
      if (edits) {
        // The removal is written with the edit, so a rerun has nothing to comment on: until the comment
        // is posted, every failure carries its text for the ask.
        let note = repair.removed.length ? repairComment(repair.removed) : null;
        const removal = `the removal of ${repair.removed.length === 1 ? 'a line' : `${repair.removed.length} lines`}`;
        // Whether a description still holds every line this edit removed: more copies of each than the text
        // it wrote has. A rerun then removes them and comments.
        const copies = (s, line) => s.split('\n').filter((l) => l.trim() === line.trim()).length;
        const stillHeld = (s) => repair.removed.every((l) => copies(s, l.text) > copies(draft, l.text));
        try { jira.edit(key, draft); } catch (e) {
          if (!note) throw e;
          // desk-jira edit can fail after its write landed (its own read-back failing), so the ticket says.
          let still;
          try {
            const now = jira.read(key);
            if (!now) throw new Error(`Jira could not return ${key}`);
            still = stillHeld(String(now.description ?? ''));
          } catch (e2) {
            throw new Error(`${firstLine(e)}, and whether it was written could not be checked (${firstLine(e2)}); if the lines this comment names are gone from the description, post it by hand: ${note}`);
          }
          if (still) throw e;
          wrote.push(removal);
          throw new Error(`${firstLine(e)}, though its description was written; ${byHand(note)}`);
        }
        try {
          const backText = String(jira.read(key)?.description ?? '');
          const back = designSection(backText) ?? '';
          if (note) {
            // The lines are still there, so a rerun repairs and comments: nothing to post by hand.
            if (stillHeld(backText)) { note = null; throw new Error('written, but its description reads back with the lines removed still in it'); }
            wrote.push(removal);
          }
          if (want.link && !hasLink(back)) throw new Error(`written, but its Design section reads back without ${source.url}`);
          if (want.ref && !back.includes(d.ref)) throw new Error(`written, but its Design section reads back without ${d.ref}`);
          if (want.link) wrote.push('the Claude Design link');
          if (want.ref) wrote.push(`a line naming ${d.ref}`);
          if (note && perms.comment !== 'yes') {
            owed = `config §3 jira-comment is "${perms.comment ?? 'unset'}"; ${byHand(note)}`;
          } else if (note) {
            try { jira.comment(key, note); } catch (e) { throw new Error(`its comment failed (${firstLine(e)})`); }
            note = null;
            wrote.push('a comment naming what was removed');
          }
        } catch (e) {
          throw note ? new Error(`${firstLine(e)}; ${byHand(note)}`) : e;
        }
      }
      const p = want.screens ? pending ?? await unsent() : null;
      if (p?.why) throw new Error(p.why);
      // None left unsent: every screen was attached already, so nothing is sent.
      if (p?.shots.length) {
        const sent = sendScreens(d.name, p.dir, p.shots, (files) => jira.attach(key, files));
        const names = new Set((jira.read(key)?.attachment ?? []).map((a) => String(a?.filename ?? '')));
        const missing = sent.filter((n) => !names.has(n));
        if (missing.length) throw new Error(`attached, but ${key} reads back without ${missing.join(', ')}`);
        wrote.push(`${sent.length} screen${sent.length === 1 ? '' : 's'} (${p.from})`);
      }
    } catch (e) { failure = firstLine(e); }
    if (failure || owed) {
      fail(`${[failure, owed].filter(Boolean).join('; ')}${wrote.length ? `; ${andList(wrote)} went on before it` : ''}`);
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
  // Tracked renders count only at a board's drawn width: a render at another width is no hand-off.
  const covers = (shots, boards) => boards.every((b) => !(source.boards ?? []).some((x) => x?.name === b) || shots.some((s) => s.board === b && s.drawn));
  const trackedDir = () => {
    if (tracked !== undefined) return tracked;
    tracked = null;
    const c = (d.copies ?? []).find((x) => String(gitJson(root, `${x.tree}:screens/screens.json`)?.version) === String(source.version));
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
