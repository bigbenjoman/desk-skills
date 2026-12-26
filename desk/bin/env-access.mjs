// Which environment's credentials a step needs, by its words, and which config row names who has them.
// Config §4 "Environments you cannot reach" lists the ones the person has no credentials for (staging,
// production), and §4 People names who has each: Staging owner and Production owner, with Infra and
// security owner where that row names no one. With the list `none` or unset, nothing here applies and
// every such step stays the person's. Pure: no config is read here.

// The environments, each with the config id of the §4 People row naming who has its credentials.
export const ENV_OWNERS = Object.freeze({ staging: 'staging-owner', production: 'production-owner' });
// Who takes such a step where the environment's own row names no one, or names the person.
export const ENV_FALLBACK = 'infra-owner';

const WORDS = { staging: 'staging', production: '(?:production|prod)' };
const SECRET = '(?:credentials?|creds|secrets?|(?:api|access|signing) keys?|(?:api|auth|access) tokens?|access|env(?:ironment)? var(?:iable)?s?|databases?|db|connection string|DATABASE_URL)';
const OP = '(?:back-?fill(?:s|ing)?|dry[- ]runs?|psql|sql|seed|re-?index(?:ing)?|migrate|(?:re-?run|run|running|apply|applying|execute)\\s+(?:\\S+\\s+){0,4}?migrations?)';
// The rest of a script's name after its operation word: "backfill.mjs", "backfill:captions".
const NAME = '(?:[.:/@-]+\\w+)*';
// A word that may stand between an environment and what it holds: "staging AWS creds", never "production has access".
const BETWEEN = "(?!(?:has|have|had|is|are|was|were|with|and|or|shows?|gives?|page|pages)\\b)[\\w./'’-]+";
// What only a credential is, for the joined form, where a looser word ("access") would read a verb as one.
const KEYS = '(?:credentials?|creds|secrets?|(?:api|access|signing) keys?|(?:api|auth|access) tokens?|env(?:ironment)? var(?:iable)?s?)';
const NOT_ENV = '(?!(?:staging|production|prod)\\b)';
const needs = (env) => new RegExp([
  // "production Mux and database credentials", "production Mux, database and AWS credentials".
  `\\b${env}(?:['’]s)?(?:[\\s/-]+${NOT_ENV}${BETWEEN},?){1,3}\\s+(?:and|or|&)\\s+(?:${NOT_ENV}${BETWEEN}\\s+)?${KEYS}\\b`,
  `\\b${env}(?:['’]s)?(?:[\\s/-]+${BETWEEN}){0,2}[\\s/-]+${SECRET}\\b`,
  `\\b${SECRET}\\s+(?:to|for|on|in|of)\\s+(?:\\S+\\s+){0,2}?${env}\\b`,
  `\\b${OP}\\b${NAME}(?:\\s+\\S+){0,8}?\\s+(?:on|against|in|to|for|into)\\s+(?:the\\s+)?(?:live\\s+)?${env}\\b`,
  `\\b${env}\\s+(?:${BETWEEN}\\s+)?(?:${OP}|migrations?)\\b`,
].join('|'), 'i');
const byEnv = (make) => Object.fromEntries(Object.entries(WORDS).map(([env, words]) => [env, make(words)]));
const NEEDS = byEnv(needs);
const NAMED = byEnv((words) => new RegExp(`\\b${words}\\b`, 'i'));
const DOES = new RegExp(`\\b${OP}\\b`, 'i');
// The §3 rows whose step is a write to one environment.
const ROW_ENV = { 'staging-write': 'staging', 'standing-prod-migration': 'production' };

// The environments whose credentials the step in `text` needs. `after` is a follow step's gate and `row`
// its §3 row: a step held until production that runs an operation and names no environment runs it there.
export function envsNeeded(text, { after = null, row = null } = {}) {
  // An underscore inside a lowercase name parts its words ("backfill_captions.py"); any other is markup.
  const said = String(text ?? '').replace(/(?<=[a-z0-9])_(?=[a-z0-9])/g, '-').replace(/[`*_]/g, '');
  const sentences = said.split(/[;\n]|[.!?](?=\s|$)/);
  const out = Object.keys(WORDS).filter((env) => ROW_ENV[row] === env || sentences.some((s) => NEEDS[env].test(s)));
  if (!out.length && after === 'production' && !NAMED.staging.test(said) && DOES.test(said)) return ['production'];
  return out;
}

// The environments the "Environments you cannot reach" row's `items` name.
export const lackedEnvs = (items) => [].concat(items ?? []).map((x) => String(x ?? '').trim().toLowerCase()).filter((x) => Object.hasOwn(ENV_OWNERS, x));
// The first environment the step in `text` needs that is one of `lacks`, or null.
export const lackedEnv = (text, lacks, opts) => (lacks?.length ? envsNeeded(text, opts).find((env) => lacks.includes(env)) ?? null : null);
