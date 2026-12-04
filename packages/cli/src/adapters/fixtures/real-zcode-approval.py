"""Exercise the installed ZCode TUI against a synthetic local model and real hook."""
import fcntl
import http.server
import json
import os
import pathlib
import pty
import select
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import threading
import time

node, cli, hook, state, mode = sys.argv[1:6]


class Model(http.server.BaseHTTPRequestHandler):
    calls = 0
    workspace = None

    def log_message(self, *_):
        pass

    def do_POST(self):
        json.loads(self.rfile.read(int(self.headers['content-length'])))
        Model.calls += 1
        if Model.calls == 1:
            delta = {'role': 'assistant', 'tool_calls': [{'index': 0, 'id': 'call_test', 'type': 'function', 'function': {'name': 'Bash', 'arguments': json.dumps({'command': f'touch {Model.workspace}/marker', 'description': 'Create marker'})}}]}
            finish = 'tool_calls'
        else:
            delta = {'role': 'assistant', 'content': 'done'}
            finish = 'stop'
        chunks = [{'id': 'chatcmpl-test', 'object': 'chat.completion.chunk', 'created': 1, 'model': 'fake-model', 'choices': [{'index': 0, 'delta': delta, 'finish_reason': None}]}, {'id': 'chatcmpl-test', 'object': 'chat.completion.chunk', 'created': 1, 'model': 'fake-model', 'choices': [{'index': 0, 'delta': {}, 'finish_reason': finish}]}]
        body = (''.join('data: ' + json.dumps(chunk) + '\n\n' for chunk in chunks) + 'data: [DONE]\n\n').encode()
        self.send_response(200)
        self.send_header('content-type', 'text/event-stream')
        self.send_header('content-length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


with tempfile.TemporaryDirectory(prefix='agentmast-zcode-approval-') as directory:
    root = pathlib.Path(directory).resolve()
    test_home, workspace = root / 'home', root / 'work'
    workspace.mkdir()
    (test_home / '.zcode/cli').mkdir(parents=True)
    Model.workspace = workspace
    model = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Model)
    threading.Thread(target=model.serve_forever, daemon=True).start()
    try:
        payload = root / 'payload.json'
        capture = root / 'capture.py'
        capture.write_text('import json,sys\np=json.load(sys.stdin)\nopen(' + repr(str(payload)) + ',"w").write(json.dumps(p))\nprint("{}")\n')
        hooks = [{'type': 'process', 'command': '/usr/bin/python3', 'args': [str(capture)], 'timeoutMs': 10000}, {'type': 'process', 'command': node, 'args': [hook, 'zcode', 'permission-request', 'web-approval'], 'timeoutMs': 30000}]
        config = {'features': {'mcp': False, 'subagent': False, 'memory': False, 'skill': False}, 'plugins': {'enabled': False}, 'skills': {'enabled': False}, 'hooks': {'enabled': True, 'events': {'PermissionRequest': [{'hooks': hooks}]}}}
        (test_home / '.zcode/cli/config.json').write_text(json.dumps(config))
        provider = {'schemaVersion': 1, 'config': {'providerConfigRules': {'providerRules': [{'providerId': 'example', 'providerName': 'Example', 'config': {'group': 'standard-personal', 'access': {'type': 'api-key', 'apiKey': 'synthetic'}, 'api': {'type': 'openai-chat-completions', 'baseUrl': f'http://127.0.0.1:{model.server_port}/v1'}, 'personalModelIds': ['fake-model']}}]}, 'modelConfigRules': {'providerModelRules': [], 'manualProviderModelRules': []}, 'defaultModelSelection': {'providerId': 'example', 'modelId': 'fake-model'}}}
        provider_path = root / 'provider.json'
        provider_path.write_text(json.dumps(provider))
        preload = root / 'preload.cjs'
        preload.write_text("require('node:os').homedir=()=>process.env.AGENTMAST_ZCODE_TEST_HOME; require('node:module').syncBuiltinESMExports();")
        real_home = pathlib.Path.home().resolve()
        blocked = [real_home / '.zcode', real_home / '.zcode-beta', real_home / 'Library/Keychains']
        policy = root / 'sandbox.sb'
        policy.write_text('(version 1) (allow default) (deny file-read* file-write* ' + ' '.join(f'(subpath {json.dumps(str(path))})' for path in blocked) + ')')
        env = {'PATH': '/usr/bin:/bin:/usr/sbin:/sbin', 'TMPDIR': str(root), 'TERM': 'xterm-256color', 'AGENTMAST_ZCODE_TEST_HOME': str(test_home), 'AGENTDECK_STATE_DIR': state, 'ZCODE_DATA_BASE_DIR': str(test_home), 'ZCODE_STORAGE_DIR': str(test_home / '.zcode'), 'ZCODE_PERSONAL_PROVIDER_CONFIG_FILE': str(provider_path), 'NODE_OPTIONS': '--require=' + str(preload)}
        command = ['/usr/bin/sandbox-exec', '-f', str(policy), node, cli, '--cwd', str(workspace), '--mode', 'build', '--no-color']
        master, slave = pty.openpty()
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 120, 0, 0))
        proc = subprocess.Popen(command, env=env, cwd=workspace, stdin=slave, stdout=slave, stderr=slave, start_new_session=True)
        os.close(slave)
        output = b''
        started = time.monotonic()
        prompt_sent = native_sent = False
        try:
            while time.monotonic() - started < 25 and proc.poll() is None:
                if not prompt_sent and time.monotonic() - started > 4:
                    os.write(master, b'Create the marker using Bash.\r')
                    prompt_sent = True
                if select.select([master], [], [], 0.1)[0]:
                    try:
                        output += os.read(master, 65536)
                    except OSError:
                        break
                if mode == 'native' and not native_sent and b'Approval required: Bash' in output and (pathlib.Path(state) / 'approval-ready').exists():
                    os.write(master, b'\r')  # ZCode highlights Deny by default.
                    native_sent = True
                if payload.exists() and Model.calls >= 2:
                    break
            if not payload.exists() or Model.calls < 2:
                raise RuntimeError('ZCode did not complete the permission request')
            data = json.loads(payload.read_text())
            if data.get('hook_event_name') != 'PermissionRequest' or data.get('tool_name') != 'Bash' or data.get('cwd') != str(workspace):
                raise RuntimeError('unexpected native hook payload')
            if 'permission_suggestions' in data or 'permissionSuggestions' in data:
                raise RuntimeError('ZCode provided unexpected suggestions; update the capability assessment')
            if (workspace / 'marker').exists() != (mode != 'native'):
                raise RuntimeError('tool execution did not match the winning decision')
            print(f'{mode}: real ZCode TUI and hook passed; no permission suggestions')
        finally:
            if proc.poll() is None:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            proc.wait(timeout=5)
            os.close(master)
    finally:
        model.shutdown()
        model.server_close()
