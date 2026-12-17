// suite: follow-step gate git answers (a commit git has and a commit on a ref's line, kept across builds and processes)
// layer: L1
// covers: desk/bin/follow-git.mjs desk/bin/needs-you.mjs
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`);
};
const S = scratch('follow-git-');
const sha = (c) => c.repeat(40);
const [A, B, C, T1, T2, OLD] = ['a', 'b', 'c', '1', '2', '0'].map(sha);

// A fake git: `has` the commits it holds, `on` each tip's line (oldest first, the tip last). It counts the
// questions it is asked, by kind.
function fakeGit({ has, on }) {
  const asked = [];
  const git = (args) => {
    asked.push(args[0]);
    if (args[0] === 'rev-parse') { const x = args[3].replace('^{commit}', ''); return x === 'origin/main' ? on.main : has.includes(x) ? x : null; }
    if (args[0] === 'merge-base') { const line = on[args[2]] ?? []; return line.includes(args[1]) ? args[1] : (line[0] ?? null); }
    return null;
  };
  return { git, asked };
}
const count = (asked, kind) => asked.filter((k) => k === kind).length;
// A process starting again: this one saves what it kept, and a fresh copy of the module (a new URL is a
// new instance), knowing nothing in memory, reads it from disk.
let M, n = 0;
const load = async () => { M = await import(`../desk/bin/follow-git.mjs?process=${++n}`); };
const followGit = (...a) => M.followGit(...a), saveFollowGit = () => M.saveFollowGit();
const again = async () => { saveFollowGit(); await load(); };
await load();

{
  const state = join(S, 'repo-a');
  mkdirSync(state, { recursive: true });
  const lines = { main: T1, [T1]: [A, B, T1], [T2]: [A, B, T1, C, T2] };
  let f = fakeGit({ has: [A, B, C, T1, T2], on: lines });
  let g = followGit(state, f.git);
  t('a commit and a ref are asked of git the first time', [g.commit(A), g.commit('origin/main'), count(f.asked, 'rev-parse')], [A, T1, 2]);
  t('a commit on the line is asked of git the first time', [g.within(A, T1), g.within(B, T1), count(f.asked, 'merge-base')], [true, true, 2]);
  t('the same two commits are not asked again in the process', [g.within(A, T1), count(f.asked, 'merge-base')], [true, 2]);

  await again();
  t('what was found is saved in the state folder', existsSync(join(state, 'follow-git.json')), true);
  f = fakeGit({ has: [A, B, C, T1, T2], on: lines });
  g = followGit(state, f.git);
  t('in a new process a commit found before asks git nothing', [g.commit(A), count(f.asked, 'rev-parse')], [A, 0]);
  t('a ref is asked of git every time', [g.commit('origin/main'), count(f.asked, 'rev-parse')], [T1, 1]);
  t('in a new process a commit found on the same tip asks git nothing', [g.within(A, T1), g.within(B, T1), count(f.asked, 'merge-base')], [true, true, 0]);

  // The ref moves forward to T2: one question about the tips answers every commit found on T1.
  t('after the ref moves forward, the commits found on the old tip cost one question', [g.within(A, T2), g.within(B, T2), count(f.asked, 'merge-base')], [true, true, 1]);
  t('a commit not found before is asked of git', [g.within(C, T2), count(f.asked, 'merge-base')], [true, 2]);
  await again();
  f = fakeGit({ has: [A, B, C, T1, T2], on: lines });
  g = followGit(state, f.git);
  t('each commit is kept on the newest tip it was found on', [g.within(A, T2), g.within(B, T2), g.within(C, T2), count(f.asked, 'merge-base')], [true, true, true, 0]);
}

{
  // A ref moved back (a force-push): the old tip is not on the new line, so each commit is asked again.
  const state = join(S, 'repo-b');
  mkdirSync(state, { recursive: true });
  const lines = { main: T1, [T1]: [A, T1], [OLD]: [OLD] };
  let f = fakeGit({ has: [A, T1, OLD], on: lines });
  followGit(state, f.git).within(A, T1);
  await again();
  f = fakeGit({ has: [A, T1, OLD], on: lines });
  const g = followGit(state, f.git);
  t('a commit on a tip no longer on the ref\'s line is not taken as on it', [g.within(A, OLD), count(f.asked, 'merge-base')], [false, 2]);
}

{
  // A no is never kept: a commit not fetched yet, or not on the ref yet, may be later.
  const state = join(S, 'repo-c');
  mkdirSync(state, { recursive: true });
  let f = fakeGit({ has: [T1], on: { main: T1, [T1]: [T1] } });
  let g = followGit(state, f.git);
  t('a commit git does not have reads as null', [g.commit(A), g.within(A, T1)], [null, false]);
  await again();
  t('the no was not saved', existsSync(join(state, 'follow-git.json')), false);
  f = fakeGit({ has: [A, T1], on: { main: T1, [T1]: [A, T1] } });
  g = followGit(state, f.git);
  t('once fetched and on the ref, it is found', [g.commit(A), g.within(A, T1), count(f.asked, 'rev-parse'), count(f.asked, 'merge-base')], [A, true, 1, 1]);
  await again();
  const kept = JSON.parse(readFileSync(join(state, 'follow-git.json'), 'utf8'));
  t('the yes is saved', Object.keys(kept).sort(), [`c:${A}`, `on:${A}`]);
}

{
  // A read git has not answered yet (desk-q's held read, still out, reads as null) is no answer: kept
  // nowhere, so once it lands the next build finds the commit on the line.
  const state = join(S, 'repo-f');
  mkdirSync(state, { recursive: true });
  let landed = false;
  const asked = [];
  const git = (args) => { asked.push(args[0]); return landed ? args[1] : null; };
  const g = followGit(state, git);
  t('a read still out reads as not on the line', g.within(A, T1), false);
  landed = true;
  t('once it lands, the same two commits are asked again and found', [g.within(A, T1), asked.length], [true, 2]);
}

{
  // A reader a test gives is asked every time, and nothing it answers is kept.
  const state = join(S, 'repo-d');
  mkdirSync(state, { recursive: true });
  const f = fakeGit({ has: [A, T1], on: { main: T1, [T1]: [A, T1] } });
  const g = followGit(state, f.git, { keep: false });
  g.commit(A); g.commit(A); g.within(A, T1); g.within(A, T1);
  saveFollowGit();
  t('with keep off every question goes to git', [count(f.asked, 'rev-parse'), count(f.asked, 'merge-base')], [2, 2]);
  t('with keep off nothing is saved', existsSync(join(state, 'follow-git.json')), false);
}

{
  // A named batch's answers are kept in its repo's state folder, beside the standing batch's.
  const repo = join(S, 'repo-e'), batch = join(repo, 'batches', 'feat');
  mkdirSync(batch, { recursive: true });
  const f = fakeGit({ has: [A, T1], on: { main: T1, [T1]: [A, T1] } });
  followGit(batch, f.git).commit(A);
  saveFollowGit();
  t('a named batch keeps them in its repo\'s state folder', [existsSync(join(repo, 'follow-git.json')), existsSync(join(batch, 'follow-git.json'))], [true, false]);
}

if (fails) { console.log(`\n${fails} failed`); process.exit(1); }
console.log('\nall passed');
