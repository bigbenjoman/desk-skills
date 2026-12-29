#!/usr/bin/env node
// The models a Codex login offers, read from the catalog codex keeps in that login's folder
// (models_cache.json under CODEX_HOME, else ~/.codex), so a configured model the login does not list is
// refused before any call, naming where it was configured and the models the login offers.
//
//   node codex-catalog.mjs check     config §3b Codex review's models against its review login's catalog
//   node codex-catalog.mjs default   the first qualified native model in the reviews catalog, for /desk-setup
//
// `check` prints one preflight line (spawn-worker.sh): `CODEXCAT ok`, `skipped` where there is nothing to
// check (the reviews run on claude, no Codex login can take them, or the row cannot be read) or the
// `FAIL` when the catalog is unreadable or a role's model is not qualified or not listed, exit 78.
// `default` prints nothing where the catalog has no qualified native model.
// Exit: 0 · 78 a configured model the catalog does not list · 2 usage or an unreadable config row.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain } from './is-main.mjs';
import { codexHome } from './codex-usage.mjs';

// In the same folder desk-codex reads each call's session log from, so both name one login.
export const catalogPath = (env = process.env) => join(codexHome(env), 'models_cache.json');

// -> { path, models: [slug, …] in the catalog's priority order, efforts: { <slug>: the efforts it takes, none where it gives
//      none }, fetched_at: when codex fetched it, as it wrote it } | { path, unreadable: why }
export function readCatalog(env = process.env) {
  const path = catalogPath(env);
  let j;
  try { j = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { return { path, unreadable: e.code === 'ENOENT' ? 'not found' : e.message.split('\n')[0] }; }
  const rows = Array.isArray(j?.models) ? j.models.filter((m) => typeof m?.slug === 'string' && m.slug) : [];
  if (!rows.length) return { path, unreadable: 'it lists no models' };
  const rank = (m) => (Number.isFinite(m.priority) ? m.priority : Infinity);
  const effortsOf = (m) => (Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : []).map((l) => l?.effort).filter((e) => typeof e === 'string' && e);
  return { path, models: [...rows].sort((a, b) => rank(a) - rank(b)).map((m) => m.slug), efforts: Object.fromEntries(rows.map((m) => [m.slug, effortsOf(m)])), fetched_at: j.fetched_at };
}

export const unreadableLine = (cat) => `this Codex login's model catalog ${cat.path} is unreadable (${cat.unreadable})`;

// The line refusing `model`, which `what` names (`config §3b Codex review (codex-models) finder model`),
// where the catalog does not list it; null where it does, or where no model is set.
export const notListed = (cat, model, what) => (!model || cat.models.includes(model) ? null
  : `${what} ${model} is not in this Codex login's catalog (${cat.path}), which offers ${cat.models.join(', ')}`);

export const REVIEW_ROW = 'config §3b Codex review (codex-models)';

// A model's family, its name less the version: `sol` for gpt-6.1-sol. Null for a name of another shape.
const familyOf = (model) => /^gpt-\d+(?:\.\d+)*-([a-z]+)$/.exec(model ?? '')?.[1] ?? null;
// The model `role` runs at in place of its configured one (in `cfg`, the parsed Codex review row), which the
// login cannot serve: the first that is not `gone` of the row's Recommended model for the role (`recommended`,
// desk-env.mjs codexRecommended), the catalog's models of the same family, the other role's configured model
// and the catalog's own, each in its priority order; null where every one is gone.
export function fallbackModel(cat, cfg, role, gone = (m) => !cat.models.includes(m), recommended = null) {
  const family = familyOf(cfg[role].model);
  const kin = family ? cat.models.filter((m) => familyOf(m) === family) : [];
  return [recommended?.[role], ...kin, cfg[role === 'finder' ? 'refuter' : 'finder'].model, ...cat.models].find((m) => m && !gone(m)) ?? null;
}

// The refusal line for each of `roles` whose model in `cfg` (the parsed Codex review row) the catalog does not list.
export const reviewFaults = (cat, cfg, roles) => roles.map((r) => notListed(cat, cfg[r].model, `${REVIEW_ROW} ${r} model`)).filter(Boolean);

// Codex's answer to a model the subscription will not serve, read from a call's error output and any final
// message: `model not found`, `model_not_found`, a model `not in catalog`, a model `not accessible`
// (`model-not-accessible`, `model_not_accessible`), or a model `not supported when using Codex` with the
// login's kind of account. A bare `not accessible` names no model (GitHub's
// `Resource not accessible by integration`), so it is no refusal.
const MODEL_REFUSED = /\bmodel\b[^\n]*\bnot (?:found|accessible|supported when using codex)\b|\bmodel[-_]not[-_](?:found|accessible)\b|\bnot in (?:the )?(?:model )?catalog\b/i;
export const modelRefusal = (text) => MODEL_REFUSED.test(text ?? '');

// The repo's reviews login as desk-codex picks it, so `check` and `default` read the catalog its calls run on.
async function reviewPick(E) {
  const { codexCallLogin } = await import('./codex-login.mjs');
  try { return codexCallLogin({ slug: E.repoSlug() }); } catch (e) { return { dead: `the review logins could not be read (${e.message})` }; }
}

async function check() {
  const E = await import('./desk-env.mjs');
  let cfg;
  try { cfg = E.codexReview(); } catch (e) { console.log(`  CODEXCAT skipped  (the row could not be read: ${e.message})`); process.exit(2); }
  const pick = await reviewPick(E);
  if (pick.dead) { console.log(`  CODEXCAT skipped  (${pick.dead}, so no Codex model runs)`); return; }
  if (pick.runner !== 'codex') { console.log('  CODEXCAT skipped  (the reviews subscription is not a Codex one, so no Codex model runs)'); return; }
  // desk-codex waits (exit 76) before its own catalog check, so a waiting login is checked once it runs.
  if (pick.wait) { console.log(`  CODEXCAT skipped  (${pick.wait.why}, so the review waits and no Codex model runs yet)`); return; }
  const cat = readCatalog(pick.env);
  if (cat.unreadable) { console.log(`  CODEXCAT FAIL     (${unreadableLine(cat)}; review held)`); process.exit(78); }
  const { isFixedNativeModel, nativeModel } = await import('./worker-policy.mjs');
  const roles = ['finder', 'refuter'];
  const faults = reviewFaults(cat, cfg, roles);
  for (const role of roles) {
    const model = cfg[role].model;
    if (model ? !isFixedNativeModel(model) : !nativeModel(codexHome(pick.env))) faults.push(`${REVIEW_ROW} ${role} model ${model ?? 'default'} cannot be verified`);
  }
  if (!faults.length) { console.log(`  CODEXCAT ok       (finder ${cfg.finder.model ?? 'default'}, refuter ${cfg.refuter.model ?? 'default'})`); return; }
  for (const f of faults) console.log(`  CODEXCAT FAIL     (${f})`);
  process.exit(78);
}

// The reviews login's catalog default; with no Codex reviews login, the caller's own (CODEX_HOME, else ~/.codex).
async function printDefault() {
  const pick = await reviewPick(await import('./desk-env.mjs'));
  const { loginEnv } = await import('./logins.mjs');
  const env = pick.dead || pick.runner !== 'codex' ? process.env : pick.wait && pick.sub ? loginEnv(pick.sub, pick.env) : pick.env;
  const cat = readCatalog(env);
  const { isFixedNativeModel } = await import('./worker-policy.mjs');
  const model = cat.models?.find(isFixedNativeModel);
  if (model) console.log(model);
}

// What each subcommand runs.
export const SUBCOMMANDS = { check, default: printDefault };

if (isMain(import.meta.url, process.argv[1])) {
  const cmd = process.argv[2];
  // Not awaited: a module check imports may import this one, which must have finished evaluating.
  if (Object.hasOwn(SUBCOMMANDS, cmd) && process.argv.length === 3) SUBCOMMANDS[cmd]();
  else { console.error('usage: codex-catalog.mjs check | default'); process.exit(2); }
}
