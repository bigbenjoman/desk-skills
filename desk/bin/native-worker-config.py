#!/usr/bin/env python3
"""Read the selected native subscription's model and the configuration layers safely."""
import json
import pathlib
import sys
import tomllib

home = pathlib.Path(sys.argv[1])
cwd = pathlib.Path(sys.argv[2]).resolve(strict=True)
user = home / 'config.toml'
# Only these known settings are compatible with the existing Desk worker sandbox.
# Additional policy/profile/endpoint settings require qualification before a start.
allowed = {'model', 'model_provider', 'model_reasoning_effort', 'approvals_reviewer',
           'notify', 'marketplaces', 'plugins', 'mcp_servers', 'desktop', 'tui', 'projects',
           'features', 'approval_policy', 'sandbox_mode'}
paths = [user, pathlib.Path('/etc/codex/config.toml')]
paths += [directory / '.codex/config.toml' for directory in [cwd, *cwd.parents]]
servers = set()
model = None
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
    if config.get('features'):
        raise ValueError('custom feature policy')
    if path == user:
        model = config.get('model')
    elif 'model' in config and config['model'] != model:
        raise ValueError('conflicting model configuration')
    if any(not isinstance(key, str) for key in config.get('mcp_servers', {})):
        raise ValueError('invalid server name')
    servers.update(config.get('mcp_servers', {}))
# Do not change or bypass execpolicy rules or hooks. An explicit hook file requires review.
for file in [home / 'hooks.json', *[p / '.codex/hooks.json' for p in [cwd, *cwd.parents]]]:
    if file.exists():
        raise ValueError('unqualified hook definition')
auth = json.loads((home / 'auth.json').read_text())
if auth.get('auth_mode') != 'chatgpt':
    raise ValueError('not subscription authentication')
print(json.dumps({'model': model, 'servers': sorted(servers)}))
