#!/usr/bin/env python3
"""Read the selected native subscription's model and the configuration layers safely."""
import json
import pathlib
import re
import subprocess
import sys
import tomllib

home = pathlib.Path(sys.argv[1])
cwd = pathlib.Path(sys.argv[2]).resolve(strict=True)
user = home / 'config.toml'
# Only these known settings are compatible with the existing Desk worker sandbox.
# Additional policy/profile/endpoint settings require qualification before a start.
allowed = {'model', 'model_provider', 'model_reasoning_effort', 'approvals_reviewer',
           'notify', 'marketplaces', 'plugins', 'mcp_servers', 'desktop', 'tui', 'projects',
           'features', 'approval_policy', 'sandbox_mode',
           'service_tier', 'notice', 'shell_environment_policy', 'hooks'}
# The one variable the Codex app sets in its shell environment policy: a digest its browser tool trusts.
app_variables = {'NODE_REPL_TRUSTED_BROWSER_CLIENT_SHA256S'}
# The one feature the Codex app turns off, in the login's own file. Any other name, or any feature in a
# repo's or the machine's file, could switch off a protection that is on by default.
app_features = {'js_repl'}


def refuse_app_settings(config, login):
    """Hold the settings the Codex app writes for itself to the harmless forms it writes."""
    features = config.get('features', {})
    if set(features) - (app_features if login else set()) or any(value is not False for value in features.values()):
        raise ValueError('custom feature policy')
    if config.get('service_tier', 'default') != 'default':
        raise ValueError('custom service tier')
    if set(config.get('notice', {})) - {'model_migrations'}:
        raise ValueError('unqualified notice')
    environment = config.get('shell_environment_policy', {})
    if set(environment) - {'set'} or set(environment.get('set', {})) - app_variables:
        raise ValueError('custom shell environment policy')
    if set(config.get('hooks', {})) - {'state'}:
        raise ValueError('unqualified hook definition')


paths = [user, pathlib.Path('/etc/codex/config.toml')]
root = cwd
try:
    git_root = pathlib.Path(subprocess.check_output(['git', '-C', str(cwd), 'rev-parse', '--show-toplevel'], stderr=subprocess.DEVNULL, text=True, timeout=2).strip()).resolve(strict=True)
    if cwd.is_relative_to(git_root):
        root = git_root
except (OSError, subprocess.SubprocessError):
    pass
project_dirs = [p for p in [cwd, *cwd.parents] if p.is_relative_to(root)]
paths += [directory / '.codex/config.toml' for directory in project_dirs]
servers = set()
sandbox_mode = False  # whether any layer sets one: Codex then drops a permission profile
model = None
model_pattern = re.compile(sys.argv[3])
review_model = sys.argv[4] if len(sys.argv) > 4 else None
for path in dict.fromkeys(paths):
    if not path.exists():
        continue
    config = tomllib.loads(path.read_text())
    if set(config) - allowed:
        raise ValueError('unqualified configuration field')
    if config.get('model_provider', 'openai') != 'openai':
        raise ValueError('non-native provider')
    if config.get('approval_policy', 'never') != 'never':
        raise ValueError('custom approval policy')
    if config.get('sandbox_mode', 'workspace-write') != 'workspace-write':
        raise ValueError('custom sandbox policy')
    sandbox_mode = sandbox_mode or 'sandbox_mode' in config
    refuse_app_settings(config, login=path == user)
    if path == user:
        model = config.get('model')
    elif 'model' in config and config['model'] != model and not review_model:
        raise ValueError('conflicting model configuration')
    if 'model' in config and (not isinstance(config['model'], str) or not model_pattern.fullmatch(config['model'])):
        raise ValueError('unqualified model configuration')
    if any(not isinstance(key, str) for key in config.get('mcp_servers', {})):
        raise ValueError('invalid server name')
    servers.update(config.get('mcp_servers', {}))
# Do not change or bypass execpolicy rules. A repo's own .codex/hooks.json may stand, as worker-policy.mjs
# turns hooks off for the calls it builds and each bare probe passes --disable hooks itself; a hook file
# in the login's folder requires review.
if (home / 'hooks.json').exists():
    raise ValueError('unqualified hook definition')
auth = json.loads((home / 'auth.json').read_text())
if auth.get('auth_mode') != 'chatgpt':
    raise ValueError('not subscription authentication')
print(json.dumps({'model': review_model or model, 'servers': sorted(servers), 'sandboxMode': sandbox_mode}))
