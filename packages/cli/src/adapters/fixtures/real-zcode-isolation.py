"""Probe the installed ZCode CLI with a disposable config and a macOS sandbox."""
import json
import os
import pathlib
import subprocess
import sys
import tempfile

node, cli = sys.argv[1:3]
real_home = pathlib.Path.home().resolve()
with tempfile.TemporaryDirectory(prefix='agentmast-zcode-isolation-') as root:
    root = pathlib.Path(root).resolve()
    test_home = root / 'home'
    workspace = root / 'workspace'
    config = test_home / '.zcode/cli/config.json'
    config.parent.mkdir(parents=True)
    (workspace / '.zcode').mkdir(parents=True)
    config.write_text(json.dumps({'hooks': {'enabled': True}}))
    (workspace / '.zcode/config.json').write_text(json.dumps({'hooks': {'enabled': True, 'events': {'SessionStart': [{'hooks': [{'type': 'command', 'command': 'echo agentmast-isolated'}]}]}}}))
    guard = root / 'guard'
    guard.mkdir()
    preload = root / 'preload.cjs'
    preload.write_text('''const os = require('node:os');
const fs = require('node:fs');
os.homedir = () => process.env.AGENTMAST_ZCODE_TEST_HOME;
const append = fs.appendFileSync;
const trace = path => { if (String(path) === process.env.AGENTMAST_ZCODE_TEST_CONFIG) append(process.env.AGENTMAST_ZCODE_TEST_TRACE, 'read\\n'); };
const readSync = fs.readFileSync;
fs.readFileSync = function(path, ...args) { trace(path); return readSync.call(this, path, ...args); };
const read = fs.promises.readFile;
fs.promises.readFile = function(path, ...args) { trace(path); return read.call(this, path, ...args); };
require('node:module').syncBuiltinESMExports();
''')
    blocked = [real_home / '.zcode', real_home / '.zcode-beta', real_home / 'Library/Keychains', guard]
    policy = root / 'sandbox.sb'
    policy.write_text('(version 1) (allow default) (deny file-read* file-write* ' + ' '.join(f'(subpath {json.dumps(str(path))})' for path in blocked) + ')')
    sandbox = ['/usr/bin/sandbox-exec', '-f', str(policy)]
    # Check the guard independently before trusting the profile for the real process.
    check = subprocess.run(sandbox + ['/usr/bin/stat', str(guard)], capture_output=True, timeout=5)
    if check.returncode == 0:
        raise RuntimeError('sandbox did not block the guard directory')
    if (real_home / '.zcode').exists():
        check = subprocess.run(sandbox + ['/usr/bin/stat', str(real_home / '.zcode')], capture_output=True, timeout=5)
        if check.returncode == 0:
            raise RuntimeError('sandbox did not block the real ZCode directory')
    trace_path = root / 'config-read'
    env = {
        'PATH': '/usr/bin:/bin:/usr/sbin:/sbin', 'TMPDIR': str(root),
        'AGENTMAST_ZCODE_TEST_HOME': str(test_home), 'AGENTMAST_ZCODE_TEST_CONFIG': str(config),
        'AGENTMAST_ZCODE_TEST_TRACE': str(trace_path), 'ZCODE_DATA_BASE_DIR': str(test_home),
        'ZCODE_STORAGE_DIR': str(test_home / '.zcode'), 'NODE_OPTIONS': '--require=' + str(preload),
    }
    result = subprocess.run(sandbox + [node, cli, 'hooks', 'trust', 'review', '--workspace', str(workspace), '--json'], cwd=workspace, env=env, capture_output=True, text=True, timeout=15)
    if result.returncode != 0:
        raise RuntimeError(f'isolated CLI failed with exit code {result.returncode}')
    status = json.loads(result.stdout)
    if not trace_path.exists() or 'read' not in trace_path.read_text():
        raise RuntimeError('CLI did not read the disposable user config')
    if not any(item.get('displayCommand') == 'echo agentmast-isolated' for item in status.get('items', [])):
        raise RuntimeError('CLI did not read the disposable workspace hook')
    print('real ZCode isolated config and sandbox passed')
