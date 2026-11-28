// suite: own-ticket (taking an unassigned ticket assigns it to the person, read back; someone else's is never moved)
// layer: L2
// covers: desk/bin/own-ticket.mjs
// ownTicket and readAssignee in a child process per case, against a scratch repo config and a stubbed
// desk-jira and gh on PATH that keep each ticket's assignee in a file; ownPlan, which the §3 row's
// value gates, on its own. Scratch directories only. #1591.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ownPlan, unownedLine, askLine } from '../desk/bin/own-ticket.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const OWN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'own-ticket.mjs');
const S = scratch('own-ticket-');
const D = join(S, 'data');
const FAKES = join(S, 'fakes');
mkdirSync(D, { recursive: true });
mkdirSync(FAKES, { recursive: true });

// desk-jira: get prints $D/<KEY>.json; assign logs and sets the assignee there (unless $D/<KEY>.drop
// exists: it does not stick); whoami names acc-ben. gh: issue view prints $D/issue-<n>.json; issue edit
// logs and makes ben the assignee. Every call is logged in $D/calls.
writeFileSync(join(FAKES, 'desk-jira'), `#!/bin/sh
echo "desk-jira $*" >> "${D}/calls"
case "$1" in
  get) [ -f "${D}/$2.json" ] || { echo "desk-jira: HTTP 404 from Jira" >&2; exit 1; }; cat "${D}/$2.json" ;;
  assign) [ -f "${D}/$2.fails" ] && { echo "desk-jira: HTTP 403 from Jira" >&2; exit 1; }
    [ -f "${D}/$2.drop" ] || printf '{"key":"%s","fields":{"assignee":{"accountId":"%s","displayName":"Ben"}}}\\n' "$2" "$3" > "${D}/$2.json"
    echo "assigned $2 - read back:" ;;
  whoami) echo "Ben <ben@example.com>  accountId=acc-ben" ;;
  *) exit 2 ;;
esac
`);
writeFileSync(join(FAKES, 'gh'), `#!/bin/sh
echo "gh $*" >> "${D}/calls"
case "$1 $2" in
  "issue view") cat "${D}/issue-$3.json" ;;
  "issue edit") printf '{"assignees":[{"login":"ben"}]}\\n' > "${D}/issue-$3.json" ;;
  *) exit 2 ;;
esac
`);
chmodSync(join(FAKES, 'desk-jira'), 0o755);
chmodSync(join(FAKES, 'gh'), 0o755);

// A repo config: Jira keys (or §4 Tracker none, for GitHub issues), §1 Jira account id when given.
const CFG = join(S, 'cfg');
function config({ tracker = 'jira', account = 'acc-ben' } = {}) {
  mkdirSync(join(CFG, 'repos', 'acme__widgets'), { recursive: true });
  writeFileSync(join(CFG, 'repos', 'acme__widgets', 'config.md'), `## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`acme/widgets\` |

## 1. Who you are in this repo
| Field | Value |
|---|---|
| GitHub handle | \`Ben\` |
| Jira account id | \`${account}\` |

## 4. Tracker
| Field | Value |
|---|---|
| Tracker | \`${tracker}\` |
| Ticket key pattern | \`${tracker === 'jira' ? '[A-Z]+-[0-9]+' : 'none'}\` |
`);
}
const env = { ...process.env, PATH: `${FAKES}:${process.env.PATH}`, DESK_CONFIG_ROOT: CFG, DESK_REPO_OVERRIDE: 'acme/widgets', HOME: S };
for (const k of ['DESK_CONFIG', 'DESK_GITHUB_HANDLE', 'DESK_GH_REPO', 'DESK_SLUG']) delete env[k];
// ownTicket(key) in a child, as the admit runs it: its result, and the stub calls it made.
function own(key, fn = 'ownTicket') {
  writeFileSync(join(D, 'calls'), '');
  const r = spawnSync('node', ['--input-type=module', '-e', `const m = await import(${JSON.stringify(OWN)}); console.log(JSON.stringify(m.${fn}(${JSON.stringify(key)})));`], { encoding: 'utf8', env, cwd: S });
  let out = null;
  try { out = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { out = { crashed: r.stderr.trim() }; }
  return { out, calls: readFileSync(join(D, 'calls'), 'utf8').trim().split('\n').filter(Boolean) };
}
const jira = (key, assignee) => writeFileSync(join(D, `${key}.json`), JSON.stringify({ key, fields: { status: { name: 'To Do' }, assignee } }));
const issue = (n, logins) => writeFileSync(join(D, `issue-${n}.json`), JSON.stringify({ assignees: logins.map((login) => ({ login })) }));

// ---- Jira ----------------------------------------------------------------------------------------
config();
jira('AB-1', null);
let r = own('AB-1');
t('AC1 an unassigned Jira ticket is assigned with desk-jira assign and the person\'s §1 account id', r.calls.filter((c) => c.startsWith('desk-jira assign')), ['desk-jira assign AB-1 acc-ben']);
t('AC1 and its assignee is read back after the assign', [r.calls.at(-1), r.out], ['desk-jira get AB-1 --json', { assigned: true, line: 'assigned AB-1 to you (Ben), read back' }]);
jira('AB-2', { accountId: 'acc-ben', displayName: 'Ben' });
r = own('AB-2');
t('AC5 a ticket already assigned to the person is not assigned again', [r.out.already, r.calls.some((c) => c.includes('assign'))], [true, false]);
jira('AB-3', { accountId: 'acc-sam', displayName: 'Sam' });
r = own('AB-3');
t('AC3 a ticket assigned to someone else is never reassigned', [r.out.theirs, r.out.line, r.calls.some((c) => c.includes('assign'))],
  ['Sam', 'AB-3 is assigned to Sam: left as it is (moving it is §3 jira-route)', false]);
jira('AB-4', null); writeFileSync(join(D, 'AB-4.drop'), '');
r = own('AB-4');
t('AC1 an assignment that does not read back as the person\'s is a why, not an assigned', r.out, { why: 'desk-jira assign ran, but it reads back as unassigned: the assignment did not stick' });
jira('AB-5', null); writeFileSync(join(D, 'AB-5.fails'), '');
r = own('AB-5');
t('AC1 a failed desk-jira assign is a why naming its error', r.out, { why: 'desk-jira assign failed (desk-jira: HTTP 403 from Jira)' });
r = own('AB-6');
t('AC1 an assignee that cannot be read is a why, and nothing is assigned', [r.out.why, r.calls.some((c) => c.includes('assign'))], ['its assignee could not be read (desk-jira get AB-6: desk-jira: HTTP 404 from Jira)', false]);
config({ account: 'TODO' });
jira('AB-7', null);
r = own('AB-7');
t('AC1 with §1 Jira account id unset, the signed-in Jira user\'s account id is assigned', [r.calls.filter((c) => /whoami|assign/.test(c)), r.out.assigned], [['desk-jira whoami', 'desk-jira assign AB-7 acc-ben'], true]);
r = own('slug-ticket');
t('a key that is no tracker\'s has no assignee, and nothing is called', [r.out.skip, r.calls], [true, []]);

// ---- GitHub issues -------------------------------------------------------------------------------
config({ tracker: 'none' });
issue(7, []);
r = own('issue-7');
t('AC4 an unassigned GitHub issue is assigned with gh issue edit --add-assignee @me', r.calls.filter((c) => c.startsWith('gh issue edit')), ['gh issue edit 7 --repo acme/widgets --add-assignee @me']);
t('AC4 and its assignees are read back, the person\'s handle matched without case', [r.calls.at(-1), r.out], ['gh issue view 7 --repo acme/widgets --json assignees', { assigned: true, line: 'assigned issue-7 to you (ben), read back' }]);
issue(8, ['ben']);
r = own('issue-8');
t('AC4/AC5 an issue already assigned to the person is not edited', [r.out.already, r.calls.some((c) => c.startsWith('gh issue edit'))], [true, false]);
issue(9, ['sam']);
r = own('issue-9');
t('AC3/AC4 an issue assigned to someone else is never edited', [r.out.theirs, r.calls.some((c) => c.startsWith('gh issue edit'))], ['sam', false]);
t('AC4 a GitHub issue is gated by §3 gh-issue-edit, a Jira key by §3 jira-assign-self', [own('issue-7', 'ownRow').out], ['gh-issue-edit']);
config();
t('AC1 a Jira key is gated by §3 jira-assign-self', own('AB-1', 'ownRow').out, 'jira-assign-self');

// ---- the §3 row's value --------------------------------------------------------------------------
const tickets = [{ key: 'AB-1', row: 'jira-assign-self', perm: 'yes' }, { key: 'AB-2', row: 'jira-assign-self', perm: 'ask' },
  { key: 'AB-3', row: 'jira-assign-self', perm: 'ask' }, { key: 'AB-4', row: 'jira-assign-self', perm: 'no' }, { key: 'issue-5', row: 'gh-issue-edit', perm: 'never' }];
const plain = (p) => ({ assign: [...p.assign], unowned: p.unowned.map((u) => u.key), ask: p.ask });
t('AC5 yes assigns, ask is asked about (all at once), no and anything else admits unassigned', plain(ownPlan(tickets)), { assign: ['AB-1'], unowned: ['AB-4', 'issue-5'], ask: ['AB-2', 'AB-3'] });
t('AC2 the person\'s yes at ask assigns every asked ticket, and asks nothing', plain(ownPlan(tickets, 'yes')), { assign: ['AB-1', 'AB-2', 'AB-3'], unowned: ['AB-4', 'issue-5'], ask: [] });
t('AC2 their no admits them unassigned', plain(ownPlan(tickets, 'no')), { assign: ['AB-1'], unowned: ['AB-2', 'AB-3', 'AB-4', 'issue-5'], ask: [] });
t('AC2 an answer never overrides a row at no', plain(ownPlan([{ key: 'AB-4', row: 'jira-assign-self', perm: 'no' }], 'yes')), { assign: [], unowned: ['AB-4'], ask: [] });
t('AC2 at no the line says its tracker steps run under jira-others', unownedLine({ key: 'AB-4', row: 'jira-assign-self' }),
  'AB-4 is unassigned and config §3 jira-assign-self is not "yes": admitted unassigned, so its tracker steps run under §3 jira-others');
t('AC2 the one question names every unassigned ticket and the answers', askLine(['AB-2', 'AB-3'], ['jira-assign-self', 'jira-assign-self'], 'run admit again with'),
  'AB-2 AB-3 are unassigned and config §3 jira-assign-self is "ask": ask the person once whether to take them, then run admit again with --assign yes (assign them) or --assign no (admit them unassigned)');
t('scratch data stays in the scratch directory', existsSync(join(D, 'AB-1.json')), true);

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
