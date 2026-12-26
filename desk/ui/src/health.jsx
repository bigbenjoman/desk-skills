// The Health screen (screen-spec 9.7), as its approved board draws it: every check the passes last ran,
// failing ones first with why, how long, what each holds and its fix, then desk's own row, this
// computer's free memory, and the memory Desk holds with Restart Desk (restart.jsx). The checks are read
// from GET /api/health, again on each snapshot and whenever the stream's health badge
// carries a new `rev`, so it moves as the passes record. A failing check opens the decisions of a repo
// it fails in, with the check named in the path (decisionsPath).
import { Hold, Unanswered } from './loading.jsx';
import { Afresh, BoardHead, BoardTable, Callout, CELL, GUTTER, ROW, Tag, TextLink } from './boards.jsx';
import { readAgain } from './resources.js';
import { useRead } from './connection.jsx';
import { heldLine, RestartButton, RestartDialog, useRestart } from './restart.jsx';
import { Command, clock } from './system.jsx';
import { plural } from './words.js';

// A state this app does not know, or none, is Unknown: never a pass.
const STATES = { ok: ['Passing', 'good'], moving: ['Moving', 'neutral'], stale: ['Stale', 'warn'], failed: ['Failing', 'fail'] };
const stateOf = (row) => (Object.hasOwn(STATES, row.state ?? '') ? STATES[row.state] : ['Unknown', 'neutral']);
const known = (row) => stateOf(row)[0] !== 'Unknown';
const NOT_REPORTED = 'Not reported';

// Where the decisions of `repo` open from the check `id`, whose evidence they keep on show.
export const decisionsPath = (repo, id) => `/decisions/${encodeURIComponent(repo)}/${encodeURIComponent(id)}`;

// "1 check failing · 8 pass · checked 10:07", or with every row passing only "All 8 checks pass · checked 10:07".
export function healthLine({ rows, at }) {
  const count = (state) => rows.filter((r) => r.state === state).length;
  const [failing, moving, stale, pass] = ['failed', 'moving', 'stale', 'ok'].map(count);
  const unknown = rows.filter((r) => !known(r)).length;
  const checked = at ? ` · checked ${clock(at)}` : '';
  if (rows.length && pass === rows.length) return `All ${plural(rows.length, 'check')} pass${checked}`;
  return [failing && `${plural(failing, 'check')} failing`, stale && `${stale} to reinstall`, moving && `${moving} moving`, unknown && `${unknown} unknown`, `${pass} pass`]
    .filter(Boolean).join(' · ') + checked;
}

// What a check's last run says: { lead, rest, when }. A part the read left out is said to be missing.
function evidenceOf(row) {
  if (row.state === 'failed' && row.id !== 'desk') {
    const runs = !Number.isFinite(row.runs) ? 'run count not reported' : row.runs > 1 ? `failing ${row.runs} passes` : 'failing on the last pass';
    return { lead: row.why ?? 'Reason not reported', rest: ` · ${runs} · ${row.holds ?? 'what it holds is not reported'}`, when: row.since ? `since ${clock(row.since)}` : 'start time not reported' };
  }
  const when = row.id !== 'desk' ? null : row.state === 'moving' && row.since ? `since ${clock(row.since)}` : row.at ? `checked ${clock(row.at)}` : 'check time not reported';
  return { lead: null, rest: row.text ?? NOT_REPORTED, when };
}

export function Evidence({ row }) {
  const { lead, rest, when } = evidenceOf(row);
  return (
    <>
      <p className="m-0 leading-5 break-words" data-line="">{lead && <b className="font-semibold">{lead}</b>}{rest}</p>
      {when && <p className="m-0 text-xs text-muted-fg tabular-nums" data-when="">{when}</p>}
    </>
  );
}

function NextAction({ row, go, routes, restart }) {
  const repos = row.state === 'failed' && routes.decisions ? row.repos ?? [] : [];
  const link = row.link && (
    <a href={row.link} title="Opens in your browser" onClick={(e) => { e.preventDefault(); window.desk?.openExternal?.(row.link); }} className="font-medium text-focus hover:underline">See the check ↗</a>
  );
  const none = row.state === 'ok' || !(row.fix || row.run || link || repos.length);
  if (none) return <span className="text-muted-fg">{row.state === 'ok' || row.state === 'moving' ? 'None needed' : known(row) ? 'Not reported: see the evidence' : 'The next pass checks it again'}</span>;
  return (
    <div className="flex flex-col items-start gap-1.5">
      {row.fix && <p className="m-0 leading-5 break-words" data-fix="">{row.fix}</p>}
      {row.id === 'memory' && <RestartButton restart={restart} place="restart-memory" />}
      {row.run && <div className="w-full" data-run=""><Command text={row.run} /></div>}
      {link}
      {repos.map((repo) => <TextLink key={repo} data-place={`decisions-${row.id}-${repo}`} onClick={() => go?.(decisionsPath(repo, row.id))}>Review {repo} decisions</TextLink>)}
    </div>
  );
}

function CheckRow({ id, name, tag, children, next }) {
  return (
    <tr className={ROW} data-row={id}>
      <th scope="row" className={`${CELL} text-left font-medium break-words`}>{name}</th>
      <td className={CELL}><Tag tone={tag[1]} data-state="">{tag[0]}</Tag></td>
      <td className={CELL}>{children}</td>
      <td className={CELL}>{next}</td>
    </tr>
  );
}

// This computer's free memory, from the snapshot: a reading, not a check, so the pane's line does not count it.
function HeadroomRow({ machine, go, routes }) {
  const gib = machine?.avail_gib == null ? NaN : Number(machine.avail_gib);
  const read = Number.isFinite(gib);
  const said = [`${gib.toFixed(1)} GiB free`, machine?.running != null ? plural(machine.running, 'worker') : 'worker count unknown', `cap ${machine?.cap ?? 'unknown'}`].join(' · ');
  return (
    <CheckRow id="headroom" name="Host headroom" tag={read ? ['Measured', 'neutral'] : ['Unknown', 'neutral']}
      next={routes.workers ? <TextLink onClick={() => go?.('/workers')}>Inspect workers</TextLink> : <span className="text-muted-fg">None needed</span>}>
      <p className="m-0 leading-5 tabular-nums" data-line="">{read ? said : 'No recent memory reading'}</p>
    </CheckRow>
  );
}

// What Desk itself holds, with the button that frees it: a reading too, and so not counted either.
function DeskMemoryRow({ restart }) {
  const read = Number.isFinite(restart.server) || Number.isFinite(restart.app);
  return (
    <CheckRow id="desk-memory" name="Desk memory" tag={read ? ['Measured', 'neutral'] : ['Unknown', 'neutral']} next={<RestartButton restart={restart} place="restart" />}>
      <p className="m-0 leading-5 tabular-nums" data-line="">{heldLine(restart)}</p>
    </CheckRow>
  );
}

// What the rows say, but for the digits, which are all one width. A row that says something new can take
// another line or lose its command, moving every row under it, so the rows are then drawn afresh together;
// a time, a count or the disk's GB moving on by a digit leaves them be.
const shapeOf = (rows) => JSON.stringify(rows).replace(/\d/g, '0');

const COLS = [{ name: 'Check', w: 14 }, { name: 'State', w: 11 }, { name: 'Evidence', w: 42 }, { name: 'Next action', w: 33 }];

export function Health({ snapshot, go, routes = {}, get = (u, o) => fetch(u, o) }) {
  // A read that fails after one answered keeps that answer and says nothing (connection.jsx useRead).
  const read = useRead(get, '/api/health', `${snapshot?.at} ${snapshot?.health?.rev}`, "desk can't read the health checks.");
  const restart = useRestart(get);
  const h = read?.body ?? null;
  const error = read?.error ?? null;
  const failing = h?.rows.filter((r) => r.state === 'failed' && r.id !== 'desk') ?? [];
  const desk = h?.rows.find((r) => r.id === 'desk');
  const rest = h?.rows.filter((r) => r.id !== 'desk' && r.state !== 'failed') ?? [];
  // desk's own row is above the passing checks unless it passes, then last.
  const rows = [...failing, ...(desk && desk.state !== 'ok' ? [desk] : []), ...rest, ...(desk?.state === 'ok' ? [desk] : [])];
  return (
    <main className="flex h-full min-h-0 flex-col" aria-label="Health">
      <BoardHead title="Health" line={h && healthLine(h)} url="/api/health" data-sub="" />
      <div className={`flex min-h-0 flex-1 flex-col gap-4 overflow-auto pt-2 pb-6 ${GUTTER}`}>
        {!h && !error && <Hold className="h-9 w-full shrink-0" />}
        {error && <Unanswered error={error} retry={() => readAgain('/api/health')} />}
        {h && (
          <Afresh by={shapeOf(h.rows)} className="flex flex-col gap-4 tabular-nums" data-checks="">
            {failing.length > 0 && (
              <Callout data-incident="">
                <b className="mr-3 font-semibold">{plural(failing.length, 'check')} failing</b>
                {failing.map((r) => `${r.name} ${r.holds ?? 'does not say what it holds'}`).join('; ')}.
              </Callout>
            )}
            <BoardTable label="Checks" cols={COLS}>
              <tbody>
                {rows.map((r) => <CheckRow key={r.id} id={r.id} name={r.name ?? r.id} tag={stateOf(r)} next={<NextAction row={r} go={go} routes={routes} restart={restart} />}><Evidence row={r} /></CheckRow>)}
                <HeadroomRow machine={snapshot?.machine} go={go} routes={routes} />
                <DeskMemoryRow restart={restart} />
              </tbody>
            </BoardTable>
          </Afresh>
        )}
      </div>
      {restart.asking && <RestartDialog asking={restart.asking} confirm={restart.confirm} close={restart.close} />}
    </main>
  );
}
