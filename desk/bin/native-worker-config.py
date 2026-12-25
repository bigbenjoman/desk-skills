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
# The file being read, as a refusal names it: a review may post it, so never by its path.
where = "the login's config.toml"


def refuse(what, names=()):
    """Stop, naming the settings and the file at fault but no setting's value."""
    named = f" ({', '.join(sorted(map(str, names)))})" if names else ''
    raise ValueError(f'{what}{named} in {where}')


def refuse_app_settings(config, login):
    """Hold the settings the Codex app writes for itself to the harmless forms it writes."""
    features = config.get('features', {})
    custom = {name for name, value in features.items() if value is not False or name not in (app_features if login else set())}
    if custom:
        refuse('custom feature policy', custom)
    if config.get('service_tier', 'default') != 'default':
        refuse('custom service tier')
    notices = set(config.get('notice', {})) - {'model_migrations'}
    if notices:
        refuse('unqualified notice', notices)
    environment = config.get('shell_environment_policy', {})
    variables = (set(environment) - {'set'}) | (set(environment.get('set', {})) - app_variables)
    if variables:
        refuse('custom shell environment policy', variables)
    hooks = set(config.get('hooks', {})) - {'state'}
    if hooks:
        refuse('unqualified hook definition', hooks)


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
    where = "the login's config.toml" if path == user else "the repo's .codex/config.toml" if path.name == 'config.toml' and path.parent.name == '.codex' else "the machine's Codex config.toml"
    try:
        config = tomllib.loads(path.read_text())
    except tomllib.TOMLDecodeError as error:
        refuse(f'unreadable TOML, {error},')
    fields = set(config) - allowed
    if fields:
        refuse('unqualified configuration field', fields)
    if config.get('model_provider', 'openai') != 'openai':
        refuse('non-native provider')
    if config.get('approval_policy', 'never') != 'never':
        refuse('custom approval policy')
    if config.get('sandbox_mode', 'workspace-write') != 'workspace-write':
        refuse('custom sandbox policy')
    sandbox_mode = sandbox_mode or 'sandbox_mode' in config
    refuse_app_settings(config, login=path == user)
    if path == user:
        model = config.get('model')
    elif 'model' in config and config['model'] != model and not review_model:
        refuse('conflicting model configuration')
    if 'model' in config and (not isinstance(config['model'], str) or not model_pattern.fullmatch(config['model'])):
        refuse('unqualified model configuration')
    if any(not isinstance(key, str) for key in config.get('mcp_servers', {})):
        refuse('invalid server name')
    servers.update(config.get('mcp_servers', {}))
# Do not change or bypass execpolicy rules. A repo's own .codex/hooks.json may stand, as worker-policy.mjs
# turns hooks off for the calls it builds and each bare probe passes --disable hooks itself; a hook file
# in the login's folder requires review.
where = "the login's folder"
if (home / 'hooks.json').exists():
    refuse('unqualified hook definition', ['hooks.json'])
auth = json.loads((home / 'auth.json').read_text())
if auth.get('auth_mode') != 'chatgpt':
    refuse('not subscription authentication', ['auth.json'])
print(json.dumps({'model': review_model or model, 'servers': sorted(servers), 'sandboxMode': sandbox_mode}))
