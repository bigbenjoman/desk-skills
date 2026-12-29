// suite: pass promotion open (a batch's promotion or epic PR looked for and opened as a draft)
// layer: L1
// covers: desk/bin/pass/promotion-open.mjs
// gh, the opening commit and the queue are stubs: no process starts. That the pass wires them is
// test_base_sync_epic.sh's.
import { join } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('pass-promotion-open-');
for (const k of Object.keys(process.env)) if (k.startsWith('DESK_')) delete process.env[k];
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'home', '.claude', 'desk');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
process.env.DESK_CONFIG = join(T, 'none.md');
const { openPromotion } = await import('../desk/bin/pass/promotion-open.mjs');

const own = { number: 7, headRefName: 'feat/x', baseRefName: 'main', isCrossRepository: false };
const URL = 'https://github.com/acme/widgets/pull/300';
// One pass's step. `prs`: the shared open list, or null for a pass with no tick; `listed`: what gh answers a
// list; `made`: what it answers the create. -> { gh: the lists and creates run, looks: how often the
// shared list was asked, wrote: the promotion recorded, said: the report lines, waits: the person's }
function open({ prs = [], unread = null, listed = { ok: true, out: '' }, made = { ok: true, out: URL }, ...over } = {}) {
  const r = { gh: [], looks: 0, wrote: [], said: [], waits: [], kept: [] };
  const shOut = (cmd, args) => { r.gh.push(args.slice(0, 2).join(' ')); return listed; };
  openPromotion({
    path: '/wt', carry: { slice: 2 }, title: 'E-8: promote feat/x to main', epic: 'E-8', feature: false, repo: 'acme/widgets', base: 'feat/x', source: 'main', sliceSize: 5,
    push: { perm: 'yes', key: 'base-push', ok: true }, slot: {}, shOut, openPerm: 'yes',
    lists: () => (prs && { openNow: () => { r.looks++; if (unread) throw new Error(unread); return { prs }; } }),
    create: (args, waiver, label, opened) => { r.gh.push('pr create'); r.body = args[args.indexOf('--body') + 1]; if (!made.ok) opened(); return made; },
    commit: () => ({ ok: true, ahead: 1, pushed: false }), keepSlot: (unit, n) => r.kept.push([unit, n]),
    record: ({ at, ...p }) => r.wrote.push(p), line: (l) => r.said.push(l), wait: (l) => r.waits.push(l), ...over,
  });
  return r;
}

{
  const r = open({ openPerm: 'ask' });
  t('DS-1915 AC2 a due epic PR that §3 pr-open does not let open is looked for in the shared open list, with no list of its own', [r.looks, r.gh], [1, []]);
  t('and is recorded with why, and put to the person', [r.wrote, r.waits.length, r.waits[0]?.startsWith('epic PR: not opened — config §3')], [[{ slice: 2, pr: null, why: `${/config §3 .* is "ask"/.exec(r.wrote[0]?.why)?.[0]}` }], 1, true]);
}
{
  const r = open({ feature: true, commit: () => ({ ok: false, reason: 'slot', why: 'the push waits on the preview build' }) });
  t('DS-1915 AC2 a first push waiting for the preview-build slot lists nothing of its own either, and records nothing', [r.looks, r.gh, r.wrote, r.said],
    [1, [], [], ['promotion PR: not opened this pass — the push waits on the preview build; nothing pushed, and a later pass opens it']]);
}
{
  const r = open({ prs: [{ ...own, number: 5, isCrossRepository: true }, { ...own, number: 6, baseRefName: 'feat/y' }, own] });
  t('one already open is recorded: not a fork\'s, nor one into another base', [r.wrote, r.gh], [[{ slice: 2, pr: 7, url: 'https://github.com/acme/widgets/pull/7' }], []]);
}
{
  const r = open({ commit: () => ({ ok: true, ahead: 1, pushed: true, unit: 'L-1' }) });
  t('with none open it is created, its number recorded and put on the push\'s unit', [r.gh, r.wrote, r.kept], [['pr create'], [{ slice: 2, pr: 300, url: URL }], [['L-1', 300]]]);
  t('DS-2107 AC2 the body of either kind gives a person the merge command that checks for a Codex seat', [r.body, open({ feature: true }).body].map((b) => b.includes('`node ~/.claude/desk/bin/gate.mjs may-arm <n> --merge --repo acme/widgets && gh pr merge <n> --repo acme/widgets --merge --match-head-commit <sha>`')), [true, true]);
}
{
  const r = open({ unread: 'gh pr list --state open: HTTP 502' });
  t('a shared list that cannot be read is never "none open": nothing created or recorded', [r.gh, r.wrote, r.said[0]?.includes('its PRs could not be listed (gh pr list --state open: HTTP 502)')], [[], [], true]);
}
{
  const failed = open({ made: { ok: false, out: 'HTTP 502' } });
  t('after a failed create, whether it opened anyway is listed live', [failed.gh, failed.wrote], [['pr create', 'pr list'], [{ slice: 2, pr: null, why: 'gh pr create failed: HTTP 502' }]]);
  const blind = open({ made: { ok: false, out: 'HTTP 502' }, listed: { ok: false, out: 'held' } });
  t('and where that is unread, nothing is recorded', [blind.wrote, blind.said[0]?.includes('not recorded this pass')], [[], true]);
}
{
  const r = open({ prs: null, listed: { ok: true, out: '9' } });
  t('a pass with no tick lists the base\'s PR itself', [r.gh, r.wrote[0]?.pr], [['pr list'], 9]);
  const held = open({ prs: null, listed: { ok: false, out: 'x\nheld' } });
  t('and a list it could not make records nothing', [held.gh, held.wrote, held.said[0]?.includes('could not be listed (held)')], [['pr list'], [], true]);
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
