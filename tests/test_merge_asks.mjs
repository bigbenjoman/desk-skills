// suite: merge asks (no line of desk asks a person to merge a PR without the command that checks for a Codex seat)
// layer: L1
// covers: desk/bin/**/*.mjs desk/bin/**/*.sh desk/ui/src/**/*.jsx
// GitHub's own merge button asks nothing about the review, so an ask to merge says the Codex seat is missing or
// gives gate.mjs mergeCommand, which refuses until Codex has read the head. This reads the source: a line whose
// words ask for a merge names one of the two on that line, or is in EXCUSED with why it needs neither.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// ---- what asks for a merge -----------------------------------------------------------------------------
// Not one said of desk, or told not to happen.
const NOT = String.raw`(?<!\b(?:not|not to|never|cannot|nothing|nor|desk|driver|merges or|may|would|will) )`;
const ASKS = [
  String.raw`${NOT}\bmerge (?:it|them|this|these|those|each|the rest|or close|epic|promotion|Dependabot)\b`,
  String.raw`${NOT}\bmerge (?:the PRs?\b|the pull requests?\b|#)`,
  String.raw`\bmerge\b[^.'"\x60]{0,40}\bon GitHub\b`,
  String.raw`${NOT}\bmerge PRs?\b`,
  String.raw`\b(?:you|person) (?:to )?merges?\b`,
  String.raw`\b(?:yours|one) to merge\b`,
  String.raw`\byour merge\b(?! (?:commit|base|first)\b)`,
  String.raw`\bmerg(?:e|ing)(?: it| them)? (?:is|stays) (?:yours|a person's|the person's)\b`,
  String.raw`\bmerge (?:it |them )?(?:by hand|yourself)\b`,
].map((s) => new RegExp(s, 'i'));
const COMMENT = { mjs: /^\s*(?:\/\/|\*|\/\*)/, jsx: /^\s*(?:\/\/|\*|\/\*|\{\/\*)/, sh: /^\s*#/ };
// A comment after the code asks nobody. In a shell script only the notes a queue keeps are shown to a person.
const wordsOf = (line, kind) => (COMMENT[kind].test(line) || (kind === 'sh' && !/\bqueue_note\b/.test(line)) ? '' : line.replace(/\/\*.*?\*\//g, '').replace(/\s\/\/ .*$/, ''));
export const asksMerge = (line, kind = 'mjs') => ASKS.some((re) => re.test(wordsOf(line, kind)));
// pinnedMerge is mergeCommand in words. `pinned` is what a file calls the words it built from either, so it counts
// only in one that calls one of them.
// A line that sends a person to GitHub's button is never answered, whatever its other arm says: it needs an excuse.
const BUTTON = /\bmerge (?:it|them|this|these|those) on GitHub\b/i;
const answered = (line, text) => !BUTTON.test(line) && answers(line, text);
const answers = (line, text) => /mergeCommand\(|(?:pinned|unread)Merge\(|byCommand\(|\bITS_COMMAND\b|codex|\bseat/i.test(line) || (/\bpinned(?:To)?\b/.test(line) && /(?:mergeCommand|pinnedMerge)\(/.test(text));

// ---- the lines that need neither -----------------------------------------------------------------------
// [file under desk/, a part of the line, why]. A row that matches no line that asks is to go.
const BASE = 'a merge of the base into a branch, not of a PR', STATED = 'says whose merges a config row leaves, of no one PR';
const EXCUSED = [
  // The ask is finished elsewhere, with the command or the missing seat.
  ['bin/ask-groups.mjs', "'merge or close' : 'review'", 'its detail, on the next line, has the command'],
  ['bin/pass/report.mjs', "'waits on you to merge it,'", 'the push it goes in ends with the command'],
  ['bin/unblock-asks.mjs', "hold: 'approve and merge by hand'", 'does() adds the command'],
  ['bin/unblock-view.mjs', "undraft: 'undraft and merge the PR of'", 'clearing() adds the command'],
  ['bin/promotion-owner.mjs', "next: 'a person merges it'", 'needs-you-promotion.mjs ownerNext adds the command'],
  ['bin/promotion-owner.mjs', 'next: `a person merges it: its children', 'needs-you-promotion.mjs ownerNext adds the command'],
  ['bin/needs-you-ticketless.mjs', 'putOffNeed:', 'the key a put-off is kept under; the item itself has the command'],
  // desk-q-model.mjs prNeed gives a PR with a missing seat a code and words of its own (`seat`), before any of these.
  ['bin/desk-q-merge-holds.mjs', "PERSON_MERGES = 'only a person merges it'", 'says why desk will not; the row beside it says the missing seat'],
  ['bin/desk-q-merge-holds.mjs', "NOW_NEEDS = 'now needs your merge'", 'nowNeedsText adds the missing seat'],
  ['bin/desk-q-merge-holds.mjs', "', then merge it' : ", 'mergeTail, whose line above is the missing seat'],
  ['bin/desk-q-model.mjs', "? 'your merge' : `needs", 'a row\'s short name for what it waits on'],
  ['bin/desk-q-model.mjs', 'waits for a person to merge it', 'after the `seat` return'],
  ['bin/desk-q-model.mjs', "' · merge it', null]), green: true }", 'after the `seat` return'],
  ['bin/needs-you.mjs', "case 'green': return", 'a missing seat has its own case'],
  ['bin/needs-you.mjs', "const merge = w.seat ? `then ${seated(green)}` : green ? 'then merge it on GitHub' : `then merge it once its checks are green, ${pinned}`;",
    'only for a head the last pass read green with no missing seat; its other arms give the command'],
  ['bin/digest.mjs', 'that now need your merge', 'a count; each PR\'s line is nowNeedsText'],
  ['bin/digest.mjs', '### Now needs your merge', 'a heading; each PR\'s line is nowNeedsText'],
  ['ui/src/inbox.jsx', 'const MERGE_HOLD =', 'reads needs-you\'s words'],
  ['ui/src/inbox.jsx', 'Merge it on GitHub, then come back', 'NO_CODEX keeps it off a PR with a missing seat'],
  // Desk makes the merge, or refuses it.
  ['bin/dependabot.mjs', 'Merge Dependabot PR #', 'the merge driver merges it on that answer, a clean verdict with its Codex seat at the head'],
  ['bin/gate.mjs', 'not arming auto-merge: ${held}', 'refuses; the merge driver merges it'],
  ['bin/batch-state.mjs', 'carried §4 Merge holds into', 'why may-arm or an auto-merge is refused'],
  ['bin/promotion-owner.mjs', "{ ok: false, by: null, why: ", 'why the driver does not merge it, for its log'],
  // Of no PR to merge.
  ['bin/pass/merge-stall.mjs', 'and have it merge the PR', 'asks a worker to mend the merge driver'],
  ['bin/pass/parks.mjs', 'desk may now undraft and merge it', 'desk merges it'],
  ['bin/pass/start-local.mjs', '## Your merge is held', 'tells a worker its merge waits'],
  ['bin/pass/ticketless-prs.mjs', "only where that merge is the person's", 'desk merges it; the needs-you item has the command'],
  ['bin/promotion-owner.mjs', "on the driver's merge path", 'desk merges it'],
  ['bin/base-fix.mjs', 'the next one starts from your merge', BASE],
  ['bin/fix-tries.mjs', 'So the merge is yours: ${merge}', BASE],
  ['bin/fix-tries.mjs', 'this task is your authority to merge it', BASE],
  ['bin/needs-you.mjs', "'merges or closes' : 'merge or close'", 'what done waits for, on the item that has the command'],
  ['bin/stop-review.mjs', 'so a merge by hand cannot be told from another', 'an error, about merges already made'],
  ['bin/base-fix.mjs', 'Never mark the PR ready, merge it', 'tells a worker not to'],
  ['bin/needs-you.mjs', 'Merge it by hand in the base worktree', BASE],
  ['bin/desk-env.mjs', "'pr-merge-green':", STATED],
  ['bin/desk-ui-settings.mjs', 'A person merges each PR', STATED],
  ['bin/park-words.mjs', "'autopilot-merge': 'merge PRs'", STATED],
  ['bin/park-words.mjs', "'standing-merge': 'merge PRs", STATED],
  ['bin/handoff-report.mjs', 'open or merge the PR from the session', 'how a session\'s work gets counted, of no one PR'],
];

const files = ['bin', 'ui/src'].flatMap((top) => readdirSync(join(ROOT, 'desk', top), { recursive: true, withFileTypes: true })
  .filter((d) => d.isFile() && /\.(?:mjs|sh|jsx)$/.test(d.name) && !/\.test\.jsx$/.test(d.name))
  .map((d) => relative(join(ROOT, 'desk'), join(d.parentPath ?? d.path, d.name)).split(sep).join('/')));
const used = new Set(), bare = [];
for (const f of files.sort()) {
  const text = readFileSync(join(ROOT, 'desk', f), 'utf8'), kind = f.split('.').pop();
  text.split('\n').forEach((line, i) => {
    if (!asksMerge(line, kind) || answered(line, text)) return;
    const row = EXCUSED.find(([file, part]) => file === f && line.includes(part));
    if (row) used.add(row); else bare.push(`desk/${f}:${i + 1}: ${line.trim()}`);
  });
}
for (const b of bare) console.log(b);
if (bare.length) console.log('Each line above asks for a merge: give gate.mjs mergeCommand on it, or say the Codex seat is missing (desk-q-merge-holds.mjs seatOwed, promotionSeat). Where it asks nobody to merge a PR, add it to EXCUSED with why.');
t('DS-2107 AC2: every line that asks for a merge says the Codex seat is missing or gives the guarded command', bare.length, 0);
t('and no excuse is left for a line that has gone', EXCUSED.filter((r) => !used.has(r)).map(([f, part]) => `${f}: ${part}`), []);

// ---- the bodies a skill opens a PR with ----------------------------------------------------------------
// A skill's prose tells a session what to do; the body in its command is what a person reads on the PR.
const bodies = readdirSync(join(ROOT, 'skills'), { recursive: true }).filter((f) => f.endsWith('.md'))
  .flatMap((f) => [...readFileSync(join(ROOT, 'skills', f), 'utf8').matchAll(/--body "([^"]*)"/g)].map((m) => [f, m[1]]))
  .filter(([, body]) => ASKS.some((re) => re.test(body)));
t('a skill\'s PR body asks for a merge somewhere, so this reads one', bodies.length > 0, true);
t('DS-2107 AC2: and each that does gives the guarded command', bodies.filter(([, b]) => !/gate\.mjs may-arm <n> --merge .*--match-head-commit/.test(b)).map(([f]) => f), []);

// ---- controls: wordings that ask for a merge, and ones that do not ---------------------------------------
t('control: it reads each of these as an ask', [
  "merges === 0 ? 'you merge them on GitHub'", "'desk merges those in batches it merges, and you merge the rest on GitHub'", "`${p.act === 'bump' ? 'merge or close' : 'review'} Dependabot PR`",
  "merge: { what: 'merge them on GitHub in one go' },", "'waits on you to merge it,'", "'Merge this to bring main back to the previous release'", "'Merge it to keep the rollback'",
  "undraft and merge it on GitHub, or set that row", "a person merges it once it passes", "merging it stays yours", "now needs your merge", "merge PR #${n} yourself", 'merge #${n}, or close it',
].map((l) => asksMerge(l)), Array(13).fill(true));
t('DS-2107 AC2: naming the seat in one arm does not answer for GitHub\'s button in another', ["w.seat ? seated() : 'and merge it on GitHub only once its checks are green'", "w.seat ? seated() : 'then merge it'"].map((l) => answered(l, '')), [false, true]);
t('and none of these', ['do not merge it yet', 'the merge driver does not merge it: it is red', 'so desk merges it', '// merge it on GitHub', 'const x = 1; // the person to merge it', 'merge origin/main into your branch'].map((l) => asksMerge(l)), Array(6).fill(false));
t('a shell script\'s log asks nobody, and the note it puts on a queue does', ['log "a person merges it"', 'queue_note "$4" "a person merges it"'].map((l) => asksMerge(l, 'sh')), [false, true]);

console.log(fails ? `${fails} failed` : 'all passed');
process.exitCode = fails ? 1 : 0;
