// suite: tracker switch (issue-<n> and slug tickets in flight when §4 Tracker changes from none to jira)
// layer: L2
// covers: desk/bin/desk-env.mjs, desk/bin/closing-keywords.mjs, desk/bin/desk-findings.mjs
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

// A repo whose §4 Tracker went from none to jira with a batch in flight: its live queue holds an issue
// ticket, a slug and a Jira key, and a merged issue ticket; an archived batch holds an older slug.
const dir = scratch('tracker-switch-');
const home = join(dir, 'desk');
const cfg = join(dir, 'config.md');
writeFileSync(cfg, '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/widgets` |\n| Default branch | `main` |\n\n## 4. Toolchain\n| Field | Value |\n|---|---|\n| Tracker | `jira` |\n| Jira project | `DS` |\n| Ticket key pattern | `DS-[0-9]+` |\n| Other work id patterns | `none` |\n');
const queue = join(dir, 'queue.json');
writeFileSync(queue, j({ tickets: {
  'issue-12': { key: 'issue-12', state: 'running' },
  'fix-login-bug': { key: 'fix-login-bug', state: 'triaged' },
  'DS-5': { key: 'DS-5', state: 'running' },
  'issue-13': { key: 'issue-13', state: 'done', result: { pr: 40 }, merged_at: '2026-11-20T10:00:00Z' },
} }));
// gh, stubbed: issue 99 is open, any other closed.
const bin = join(dir, 'bin');
mkdirSync(bin, { recursive: true });
writeFileSync(join(bin, 'gh'), '#!/bin/sh\n[ "$1 $2" = "issue view" ] || exit 1\ncase "$3" in 99) echo OPEN ;; *) echo CLOSED ;; esac\n', { mode: 0o755 });
Object.assign(process.env, { DESK_CONFIG: cfg, DESK_REPO_OVERRIDE: 'acme/widgets', DESK_QUEUE: queue, DESK_HOME: home, DESK_DEFAULT_BRANCH: '', PATH: `${bin}:${process.env.PATH}` });
delete process.env.DESK_BATCH;

const E = await import('../desk/bin/desk-env.mjs');
const { closesIssue } = await import('../desk/bin/closing-keywords.mjs');
const archived = join(dirname(E.batchPaths(E.repoSlug()).queue), 'batches', '.done', 'spring', 'queue.json');
mkdirSync(dirname(archived), { recursive: true });
writeFileSync(archived, j({ tickets: { 'old-cleanup': { key: 'old-cleanup', state: 'done' } } }));

// AC1 AC4: a batch holding both kinds under Tracker jira.
const kind = (k) => { const r = E.ticketKind(k); return r.ok ? r.kind : 'refused'; };
t('AC1 AC4 an issue ticket in the batch keeps kind issue under Tracker jira', kind('issue-12'), 'issue');
t('AC1 AC4 a slug ticket in the batch keeps kind slug under Tracker jira', kind('fix-login-bug'), 'slug');
t('AC1 AC4 a Jira key in the same batch is a tracker ticket', kind('DS-5'), 'tracker');
t('AC1 a slug in an archived batch keeps its kind', kind('old-cleanup'), 'slug');
t('AC1 an issue ticket no batch holds whose GitHub issue is open is kind issue', kind('issue-99'), 'issue');
t('AC1 an issue ticket no batch holds whose GitHub issue is closed is refused', kind('issue-98'), 'refused');
t('AC2 a new slug is refused under Tracker jira: new work comes from Jira', kind('brand-new-thing'), 'refused');
t('AC2 the refusal says what an issue or slug ticket needs under a tracker', /already in one of this repo's batches/.test(E.ticketKind('brand-new-thing').error), true);
{
  const r = spawnSync('node', [join(import.meta.dirname, '..', 'desk', 'bin', 'desk-env-cli.mjs'), 'ticket-kind', 'issue-12'], { encoding: 'utf8', env: process.env });
  t('AC1 desk-env ticket-kind says issue from the command line too', `${r.status} ${r.stdout.trim()}`, '0 issue');
}

// AC1 AC4: the issue ticket's PR body closes its issue, as pass.mjs writes it (desk-env ticketPrBody).
{
  const body = '## Summary\n\nFixes the thing.';
  const written = (key) => E.ticketPrBody(body, key);
  const passSrc = readFileSync(join(import.meta.dirname, '..', 'desk', 'bin', 'pass.mjs'), 'utf8');
  t('AC1 pass.mjs writes the PR body through ticketPrBody', /writeFileSync\(bodyFile, `\$\{E\.ticketPrBody\(body, t\.key\)\}\\n`\)/.test(passSrc), true);
  t('AC1 AC4 an issue ticket\'s PR body says Closes #12 under Tracker jira', closesIssue(written('issue-12'), 12), true);
  t('AC1 AC4 the line is Closes #12 on a line of its own', written('issue-12').split('\n').pop(), 'Closes #12');
  t('AC4 a Jira ticket\'s PR body in the same batch is left as written', written('DS-5'), body);
  const f = join(dir, 'body.md');
  writeFileSync(f, body);
  const r = spawnSync('node', [join(import.meta.dirname, '..', 'desk', 'bin', 'closing-keywords.mjs'), f, '--ticket', 'issue-12'], { encoding: 'utf8' });
  t('AC1 the closing-keyword check still asks an issue ticket\'s body for Closes #12', r.status === 1 && /add "Closes #12"/.test(r.stdout), true);
}

// AC3: what /desk-setup relays when the row changes.
{
  const inflight = E.inflightByShape();
  t('AC3 the tickets in flight, by shape (the merged one left out)', j(inflight), j({ issue: ['issue-12'], slug: ['fix-login-bug'], tracker: ['DS-5'], other: [] }));
  const lines = E.trackerChangeLines('none', 'jira', inflight);
  t('AC3 none -> jira gives one line', lines.length, 1);
  t('AC3 it counts the in-flight tickets of the old kind and names them', /^2 tickets in flight came in while §4 Tracker was none \(issue-12, fix-login-bug\)/.test(lines[0]), true);
  t('AC3 it says they keep working', /keep working/.test(lines[0]) && /Closes #<n>/.test(lines[0]), true);
  t('AC3 an unchanged row says nothing', E.trackerChangeLines('jira', 'jira', inflight).length, 0);
  t('AC3 a change with no ticket of the old kind in flight says nothing', E.trackerChangeLines('none', 'jira', { issue: [], slug: [], tracker: ['DS-5'], other: [] }).length, 0);
  t('AC3 jira -> none names the Jira keys still in flight', /^1 ticket in flight is a jira key \(DS-5\)/.test(E.trackerChangeLines('jira', 'none', inflight)[0] ?? ''), true);
  const r = spawnSync('node', [join(import.meta.dirname, '..', 'desk', 'bin', 'desk-env-cli.mjs'), 'tracker-change', 'none', 'jira'], { encoding: 'utf8', env: process.env });
  t('AC3 desk-env tracker-change prints the line', r.status === 0 && r.stdout.startsWith('2 tickets in flight'), true);
  const bad = spawnSync('node', [join(import.meta.dirname, '..', 'desk', 'bin', 'desk-env-cli.mjs'), 'tracker-change', 'none'], { encoding: 'utf8', env: process.env });
  t('AC3 desk-env tracker-change wants both rows', bad.status, 2);
}

// AC2: the findings filer files to Jira in desk's home repo when its tracker is jira.
const F = await import('../desk/bin/desk-findings.mjs');
{
  const stubE = (o) => ({ ghRepo: () => o.repo, configValue: (id) => ({ tracker: o.tracker, 'jira-project': 'DS', 'jira-size-field': 'none' })[id], isNone: (v) => v === 'none',
    permission: (id) => o.perms?.[id] ?? 'yes', permissionKey: (id) => id, jiraSized: E.jiraSized, createdJiraKey: E.createdJiraKey });
  t('AC2 desk\'s home repo with Tracker jira files to Jira', F.jiraFor(stubE({ repo: 'acme/desk', tracker: 'jira' }), 'acme/desk')?.project, 'DS');
  t('AC2 desk\'s home repo with Tracker none keeps GitHub issues', F.jiraFor(stubE({ repo: 'acme/desk', tracker: 'none' }), 'acme/desk'), null);
  t('AC2 another repo using desk keeps filing to desk\'s GitHub issues', F.jiraFor(stubE({ repo: 'acme/widgets', tracker: 'jira' }), 'acme/desk'), null);
  // Each Jira write needs its own §3 row, as every desk write to Jira does; no desk-jira call is made without it.
  const gated = F.jiraFor(stubE({ repo: 'acme/desk', tracker: 'jira', perms: { 'jira-create': 'no', 'jira-comment': 'ask' } }), 'acme/desk');
  t('AC2 jira-create no: no ticket is created', j(gated.create('t', 'b', 'S')), j({ ok: false, out: '', err: 'config §3 jira-create is "no"' }));
  t('AC2 jira-comment ask: no comment without file --approved', /jira-comment is "ask": post it with file --approved/.test(gated.comment('DS-1', 'b').err), true);
  t('AC2 the size goes in the body where there is no Size field', j(E.jiraSized('b', 'M')), j({ body: 'Size: M\n\nb', args: [] }));
  t('AC2 the key is read from desk-jira create', E.createdJiraKey('linting\ncreated DS-77 https://x/browse/DS-77'), 'DS-77');

  const NOW = Date.parse('2026-11-28T09:00:00.000Z');
  const clock = () => new Date(NOW);
  const seed = () => {
    const d = scratch('tracker-switch-findings-');
    const [a, b] = [
      { what: 'the pass parked a running worker as wedged while its suite waited on the test lock', evidence: ['desk/bin/pass.mjs:180'], fix: 'read the lock wait before the stall check' },
      { what: 'triage placed a two-file change in lane C', evidence: ['desk/bin/triage.sh'], fix: 'count files before the size signal' },
    ].map((f) => F.findingEntry({ finding: f, source: 'worker', at: new Date(NOW - F.DAY_MS).toISOString() }));
    F.addFindings([a, b], d);
    return { d, a, b };
  };
  const stubJira = () => {
    const calls = [];
    return {
      calls,
      jira: {
        project: 'DS',
        search: (w) => { calls.push(['search', w]); return { ok: true, out: [{ key: 'DS-40', title: 'pass reads a suite wait as a stall', state: 'To Do' }] }; },
        comment: (key, body) => { calls.push(['comment', key, body]); return { ok: true, out: '' }; },
        create: (title, body, size) => { calls.push(['create', title, size]); return { ok: true, out: 'DS-77' }; },
      },
    };
  };
  const groups = (a, b) => ({ groups: [
    { ids: [a.id], match: 'DS-40', comment: 'Seen again on a second ticket.' },
    { ids: [b.id], title: 'fix(triage): a two-file change is not lane C', what: 'Triage reads size before counting files.', acs: ['A two-file change triages as lane A or B.'], design: 'No UI.', out_of_scope: 'Lane D.', verification: 'bash tests/run.sh test_triage.sh', size: 'm' },
  ] });
  const noGh = { called: 0 };
  const gh = () => { noGh.called++; return { ok: false, out: '', err: 'gh is not the filer here' }; };

  const { d, a, b } = seed();
  const { jira, calls } = stubJira();
  let prompt = '';
  const r = F.file(d, { gh, jira, target: () => 'acme/desk', now: clock, model: (p) => { prompt = p; return { payload: groups(a, b) }; } });
  t('AC2 the search is Jira\'s, and gh is never called', calls.some((c) => c[0] === 'search') && noGh.called === 0, true);
  t('AC2 the prompt lists the Jira ticket by key and asks for a size', prompt.includes('- DS-40 [To Do]') && prompt.includes('`size`'), true);
  t('AC2 the matching finding is commented on the Jira ticket', calls.find((c) => c[0] === 'comment')?.[1], 'DS-40');
  t('AC2 the new finding is filed as a Jira ticket with the size the model gave', j(calls.find((c) => c[0] === 'create')?.slice(1)), j(['fix(triage): a two-file change is not lane C', 'M']));
  t('AC2 the run says the Jira keys', r.lines[0], 'desk findings → Jira DS: filed DS-77 fix(triage): a two-file change is not lane C, commented on DS-40');
  const recs = F.readRuns(d).filter((x) => x.kind !== 'run');
  t('AC2 each action is recorded by its key', j(recs.map((x) => [x.kind, x.key, x.tracker])), j([['commented', 'DS-40', 'jira'], ['filed', 'DS-77', 'jira']]));
  t('AC2 desk-q\'s line names the Jira project and keys', /to Jira DS: filed DS-77, commented on DS-40/.test(F.statusLines(d, NOW)[0]), true);
  t('AC2 nothing waits once both are filed', F.waiting(d).length, 0);

  // A match the search did not list is dropped, and a size outside XS..L becomes S.
  const checked = F.checkGroups({ groups: [{ ids: [a.id], match: 'DS-41', comment: 'x' }, { ...groups(a, b).groups[1], size: 'XXL' }] }, [a, b], [{ key: 'DS-40' }], { jira: true });
  t('AC2 a Jira match the search did not list is dropped', checked.dropped[0], 'a group matched DS-41, which the search did not list');
  t('AC2 a size Jira does not take is filed as S', checked.issues[0].size, 'S');

  // The dry run's draft posts to Jira on --approved, and a draft for GitHub is not posted there.
  const s2 = seed();
  const j2 = stubJira();
  F.file(s2.d, { gh, jira: j2.jira, target: () => 'acme/desk', now: clock, dryRun: true, model: () => ({ payload: groups(s2.a, s2.b) }) });
  t('AC2 the dry run posts nothing', j2.calls.filter((c) => c[0] !== 'search').length, 0);
  t('AC2 the draft says it is for Jira', JSON.parse(readFileSync(F.draftPath(s2.d), 'utf8')).tracker, 'jira');
  t('AC2 a Jira draft is not posted where this repo now files to GitHub', F.fileDraft(s2.d, { gh, now: clock }).missing, true);
  const posted = F.fileDraft(s2.d, { gh, jira: j2.jira, now: clock });
  t('AC2 --approved posts the Jira draft through Jira', j(j2.calls.filter((c) => c[0] !== 'search').map((c) => c.slice(0, 2))), j([['comment', 'DS-40'], ['create', 'fix(triage): a two-file change is not lane C']]));
  t('AC2 and gh is still never called', noGh.called + (posted.filed.length === 1 ? 0 : 1), 0);
}

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
