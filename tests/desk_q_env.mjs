// The environment a desk-q suite runs desk-q in: the caller's, less the login it runs on. An autopilot
// worker runs on a login of its own and CI on none, and desk-q reads a different login's usage for each.
// Importing it changes nothing, so a suite can use it with or without a world() of desk_q_setup.mjs.

// Every variable that picks a login or subscription, or stands in for one.
export const LOGIN_VARS = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'OPENAI_API_KEY',
  'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'DESK_SUBSCRIPTION', 'DESK_SUBSCRIPTIONS',
  'AUTOPILOT_LOGIN_DIR', 'AUTOPILOT_CODEX_HOME', 'AUTOPILOT_CODEX_SUB', 'AUTOPILOT_GO_KEY'];

// Takes the login out of `env` itself: for a suite that runs desk-q in its own process.
export function dropLogin(env = process.env) {
  for (const k of LOGIN_VARS) delete env[k];
  return env;
}

// A copy of this process's environment for a child, without the login, `values` laid over it.
export const cleanEnv = (values = {}) => ({ ...dropLogin({ ...process.env }), ...values });
