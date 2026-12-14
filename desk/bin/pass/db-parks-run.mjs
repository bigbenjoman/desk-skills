// The "parks claiming no database" step's snapshot and its one read. What it decides is parks.mjs
// decideDbParks's: a park saying the worktree has no database is checked against the Postgres
// container, and requeued with the database named where it is there.
import { perTicketDb } from '../health.mjs';
import { decideDbParks } from './parks.mjs';

const DB_PSQL_MS = 30000;

// The container's pg_database rows among `names`, read as its own superuser (POSTGRES_USER, else
// postgres): {missing} lists the names it lacks, or {error} where it could not be read. `shOut` is the
// pass's.
function dbExists(shOut, names, container = perTicketDb().container) {
  const list = names.map((n) => `'${n}'`).join(',');
  const r = shOut('docker', ['exec', container, 'sh', '-c', 'psql -U "${POSTGRES_USER:-postgres}" -d postgres -Atc "$1"', 'sh',
    `SELECT datname FROM pg_database WHERE datname IN (${list})`], { timeout: DB_PSQL_MS });
  if (!r.ok) return { error: r.timedOut ? `psql did not answer within ${DB_PSQL_MS / 1000}s` : r.out.split('\n').pop() };
  const have = new Set(r.out.split('\n').map((l) => l.trim()));
  return { missing: names.filter((n) => !have.has(n)) };
}

// The step runSteps (run-phase.mjs) runs. `queue()` reads the queue as it stands, `putOff(t)` is whether
// a person put ticket t's park off, `handlers` are the clears step's (a requeue goes through them), and
// `shOut` and `report` are the pass's.
export function dbParksStep({ queue, putOff, dry, passAt, shOut, handlers, report }) {
  return {
    name: 'parks claiming no database',
    snapshot: () => {
      const { tickets } = queue();
      const db = perTicketDb();
      return { tickets, dry, passAt, container: db.container, noDb: db.none,
        putOff: new Set(Object.values(tickets).filter(putOff).map((t) => t.key)) };
    },
    decide: decideDbParks,
    handlers: { ...handlers, 'db-exists': (a) => dbExists(shOut, a.names) },
    report,
  };
}
