// Workers stay on their login. A model cap walks the fixed family order, with Fable excluded.
import { limitModel, limitName, usageLimit } from './usage-limit.mjs';
import { endProcs, processRows, workerProcs } from './worker-stop.mjs';
import {
  readFileSync,
  realpathSync,
} from 'node:fs';
import { fileURLToPath } from 'node:url';

export const modelFamily = (model) => /(?:^|[-/])(fable|opus|sonnet)(?:$|[-[.:])/i.exec(model ?? '')?.[1].toLowerCase() ?? null;
export const safeWorkerModel = (model) => !model || /^default$/i.test(model) || modelFamily(model) === 'fable' ? 'opus' : model;
const ORDER = ['fable', 'opus', 'sonnet'];
const active = (limit, now) => limit.resetsAt != null && limit.resetsAt * 1000 > now;

export function workerModel(model, limits = [], login = null, now = Date.now()) {
  const base = safeWorkerModel(model);
  const family = modelFamily(base);
  const capped = (name) => limits.some((l) => limitModel(l.type) === name && (!l.login_dir || l.login_dir === login?.dir) && active(l, now));
  if (!family || !capped(family)) return base;
  const start = ORDER.indexOf(family);
  return [...ORDER.slice(start + 1), ...ORDER.slice(0, start)].find((name) => name !== 'fable' && !capped(name)) ?? null;
}

export function rememberModelLimit(ctx, limit, login) {
  if (!limitModel(limit?.type)) return;
  const limits = ctx.modelLimits ??= [];
  const rec = { type: limit.type, resetsAt: limit.resetsAt ?? Math.floor(Date.now() / 1000) + 300, login_dir: login?.dir ?? null };
  const i = limits.findIndex((l) => l.type === rec.type && l.login_dir === rec.login_dir);
  if (i >= 0 && (limits[i].resetsAt === rec.resetsAt || (rec.resetsAt == null && active(limits[i], Date.now())))) return;
  if (i < 0) limits.push(rec);
  else limits[i] = rec;
  if (!ctx.dry) ctx.q?.('set-batch', `model_limits=${JSON.stringify(limits)}`);
}

export function resumeOnModel(ctx, t, model, limit, { rows = processRows, end = endProcs } = {}) {
  if (ctx.dry) return false;
  let ended;
  try { ended = end(workerProcs(t.session_id, rows())); } catch { return false; }
  if (ended.left.length) return false;
  ctx.q('set', t.key, 'state=triaged', 'resume=usage', ...(limit.count != null ? [`resume_limits=${limit.count}`] : []), `usage_paused=${JSON.stringify({ type: limit.type, resets_at: limit.resetsAt })}`, `model=${model}`, `resume_why=switching model after ${limitName(limit.type)}`);
  return true;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const limit = usageLimit(readFileSync(0, 'utf8')).last;
  console.log(JSON.stringify(limit?.kind === 'limit' ? limit : null));
}
