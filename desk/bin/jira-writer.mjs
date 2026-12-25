// Reading and writing one ticket's description through desk-jira, which runs in this process's checkout, so
// on that repo's own Jira site: the design hand-off (design-migrate.mjs) and the unblock pass's field
// repairs (unblock-fields.mjs) write through it. Each write throws, saying which call failed.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { factLineNumbers } from './jira-field-repairs.mjs';
import { lastLine } from './ticket-fill.mjs';

// A Jira that does not answer is given up on, so the supervisor's tick never waits on it. An upload has no limit.
const LIMIT_MS = 60 * 1000;

// A ticket's Jira fields, or null.
export const jiraFields = (key) => {
  const r = spawnSync('desk-jira', ['get', key, '--json'], { encoding: 'utf8', timeout: LIMIT_MS, maxBuffer: 64 << 20 });
  if (r.status !== 0) return null;
  try { return JSON.parse(r.stdout)?.fields ?? null; } catch { return null; }
};

const desk = (what, args, timeout = LIMIT_MS) => {
  const r = spawnSync('desk-jira', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout, maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`desk-jira ${what} failed (${lastLine(r)})`);
  return r.stdout;
};
// `fn` given a file `name` holding `text`, in a temp folder of its own removed once `fn` is done: desk-jira
// sends a body only from a temp directory, the repo or $DESK_STATE.
export const withBodyFile = (text, fn, name = 'body.md') => {
  const tmp = mkdtempSync(join(tmpdir(), 'desk-jira-body-'));
  try {
    const file = join(tmp, name);
    writeFileSync(file, text);
    return fn(file);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
};
const withWiki = (text, fn) => withBodyFile(text.endsWith('\n') ? text : `${text}\n`, fn, 'description.wiki');

// `facts(description)` is the line numbers desk-jira refuses in it.
export const jiraWriter = {
  read: jiraFields,
  edit: (key, text) => { withWiki(text, (file) => desk('edit', ['edit', key, `description=@${file}`])); },
  facts: (text) => withWiki(text, (file) => factLineNumbers(desk('facts', ['facts', file]))),
  comment: (key, text) => { desk('comment', ['comment', key, text]); },
  attach: (key, files) => { desk('attach', ['attach', key, ...files], 0); },
};
