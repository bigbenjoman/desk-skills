// Workers stay on their login and run on Opus. At Opus's own weekly limit a worker waits: it never drops to
// a smaller model. One a config row puts on another family moves up to Opus at that family's limit.
//
//   node worker-model.mjs < stream-json log   prints the log's latest limit as JSON, or null
//   node worker-model.mjs safe <model>        prints the model a worker asked for <model> runs on
import { workerFamily } from './config-schema.mjs';
import { pick } from './subcommands.mjs';
import { limitModel, limitName, usageLimit } from './usage-limit.mjs';
import { endProcs, processRows, workerProcs } from './worker-stop.mjs';
import {
  readFileSync,
  realpathSync,
} from 'node:fs';
import { fileURLToPath } from 'node:url';

export const safeWorkerModel = (model) => !model || /^default$/i.test(model) || workerFamily(model) === 'fable' ? 'opus' : model;
const active = (limit, now) => limit.resetsAt != null && limit.resetsAt * 1000 > now;

// The limit in `limits` that caps `model` on `login` now, or null.
export const modelCap = (model, limits = [], login = null, now = Date.now()) => {
  const family = workerFamily(model);
  return (family && limits.find((l) => limitModel(l.type) === family && (!l.login_dir || l.login_dir === login?.dir) && active(l, now))) || null;
};

// The model a worker asked for `model` runs on now, or null where it waits for its limit to reset.
export function workerModel(model, limits = [], login = null, now = Date.now()) {
  const base = safeWorkerModel(model);
  const capped = (name) => modelCap(name, limits, login, now) != null;
  if (!capped(base)) return base;
  return capped('opus') ? null : 'opus';
}

// A limit with no reset time is kept for five minutes, then tried again; it never replaces one that is
// still active, whose reset time is known.
export function rememberModelLimit(ctx, limit, login) {
  if (!limitModel(limit?.type)) return;
  const limits = ctx.modelLimits ??= [];
  const rec = { type: limit.type, resetsAt: limit.resetsAt ?? Math.floor(Date.now() / 1000) + 300, login_dir: login?.dir ?? null, ...(limit.resetsAt == null ? { guessed: true } : {}) };
  const i = limits.findIndex((l) => l.type === rec.type && l.login_dir === rec.login_dir);
  if (i >= 0 && (limits[i].resetsAt === rec.resetsAt || (limit.resetsAt == null && active(limits[i], Date.now())))) return;
  if (i < 0) limits.push(rec);
  else limits[i] = rec;
  if (!ctx.dry) ctx.q?.('set-batch', `model_limits=${JSON.stringify(limits)}`);
}

// A probe that answers proves a limit with no reset time is over, so the reset guessed for it is dropped; a
// limit whose reset time is known stands until then.
export function forgetGuessedLimit(ctx, limit, login) {
  const limits = ctx.modelLimits ?? [];
  const kept = limits.filter((l) => !(l.guessed && l.type === limit?.type && (!l.login_dir || l.login_dir === login?.dir)));
  if (kept.length === limits.length) return;
  limits.splice(0, limits.length, ...kept);
  if (!ctx.dry) ctx.q?.('set-batch', `model_limits=${JSON.stringify(limits)}`);
}

// Whether limit `l` on `login` holds nothing now: Opus can run, its known reset has passed, or, with none
// known, `probe(login)` answers.
export function limitLifted(ctx, l, login, probe) {
  if (limitModel(l.type) && workerModel('opus', ctx.modelLimits, login) != null) return true;
  if (l.resetsAt != null) return Date.now() >= l.resetsAt * 1000;
  if (!probe(login).ok) return false;
  forgetGuessedLimit(ctx, l, login);
  return true;
}

export function resumeOnModel(ctx, t, model, limit, { rows = processRows, end = endProcs } = {}) {
  if (ctx.dry) return false;
  let ended;
  try { ended = end(workerProcs(t.session_id, rows())); } catch { return false; }
  if (ended.left.length) return false;
  ctx.q('set', t.key, 'state=triaged', 'resume=usage', ...(limit.count != null ? [`resume_limits=${limit.count}`] : []), `usage_paused=${JSON.stringify({ type: limit.type, resets_at: limit.resetsAt })}`, `model=${model}`, `resume_why=switching model after ${limitName(limit.type)}`);
  return true;
}

// What each subcommand runs, given its arguments; '' with none named.
export const SUBCOMMANDS = {
  ''() {
    const limit = usageLimit(readFileSync(0, 'utf8')).last;
    console.log(JSON.stringify(limit?.kind === 'limit' ? limit : null));
  },
  safe([model]) { console.log(safeWorkerModel(model)); },
};
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const { run, rest } = pick(SUBCOMMANDS, process.argv.slice(2));
  run(rest);
}
