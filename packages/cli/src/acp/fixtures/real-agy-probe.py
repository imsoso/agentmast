"""Real agy ACP with isolated fake Gemini and a local fake approval daemon."""
import http.server
import json
import os
import pathlib
import select
import subprocess
import sys
import tempfile
import threading
import time

mode, entry = sys.argv[1:3]
daemon_state = sys.argv[3] if len(sys.argv) > 3 else None


class Fixture(http.server.BaseHTTPRequestHandler):
    tool_sent = False
    approvals = []
    workspace = None
    request_arrived = threading.Event()

    def log_message(self, *_):
        pass

    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers.get('content-length', 0))))
        if self.path == '/api/events':
            self.send_response(202)
            self.end_headers()
            return
        if self.path == '/api/approvals':
            self.approvals.append(data)
            self.request_arrived.set()
            if mode == 'native':
                time.sleep(1)
            body = json.dumps({'approvalId': 'isolated', 'by': 'web', 'action': 'approve'}).encode()
            try:
                self.send_response(200)
                self.send_header('content-type', 'application/json')
                self.send_header('content-length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass
            return
        tools = (declaration for tool in data.get('tools', []) for declaration in tool.get('functionDeclarations', []))
        if any(declaration.get('name') == 'run_command' for declaration in tools) and not Fixture.tool_sent:
            Fixture.tool_sent = True
            parts = [{'functionCall': {'name': 'run_command', 'args': {'CommandLine': f'touch {Fixture.workspace}/marker', 'toolSummary': 'Create test marker', 'WaitMsBeforeAsync': 1000}}}]
        else:
            parts = [{'text': 'done'}]
        message = {'candidates': [{'content': {'role': 'model', 'parts': parts}, 'finishReason': 'STOP'}], 'usageMetadata': {'promptTokenCount': 1, 'candidatesTokenCount': 1, 'totalTokenCount': 2}}
        body = ('data: ' + json.dumps(message) + '\n\n').encode() if 'alt=sse' in self.path else json.dumps(message).encode()
        self.send_response(200)
        self.send_header('content-type', 'text/event-stream' if 'alt=sse' in self.path else 'application/json')
        self.send_header('content-length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Fixture)
threading.Thread(target=server.serve_forever, daemon=True).start()
try:
    with tempfile.TemporaryDirectory(prefix='agentmast-agy-test-') as work:
        Fixture.workspace = work
        data = pathlib.Path(work) / 'agentmast-acp'
        data.mkdir()
        (data / 'settings.json').write_text(json.dumps({'modelProvider': 'gemini', 'auth': {'type': 'gemini-api-key'}}))
        if not daemon_state:
            (pathlib.Path(work) / 'port').write_text(str(server.server_port))
            (pathlib.Path(work) / 'token').write_text('a' * 64)
        env = {key: value for key, value in os.environ.items() if not key.startswith(('GOOGLE_', 'GEMINI_', 'ANTHROPIC_', 'OPENAI_'))}
        env.update(AGENTDECK_STATE_DIR=daemon_state or work, GEMINI_HOME=work, GEMINI_API_KEY='agentmast-synthetic-key', GOOGLE_GEMINI_BASE_URL=f'http://127.0.0.1:{server.server_port}', AGY_CLI_DISABLE_AUTO_UPDATE='true', XDG_CONFIG_HOME=work, XDG_CACHE_HOME=work, XDG_STATE_HOME=work)
        proc = subprocess.Popen(['node', entry, 'acp-proxy', '--', 'agy', 'acp', '--gemini-dir', work, '--app-data-dir', 'agentmast-acp', '--disable-telemetry'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=env, cwd=work)
        pending = b''
        native_seen = False

        def send(message):
            proc.stdin.write((json.dumps(message) + '\n').encode())
            proc.stdin.flush()

        def response(ident):
            global pending, native_seen
            deadline = time.monotonic() + 20
            while time.monotonic() < deadline:
                if b'\n' not in pending:
                    if not select.select([proc.stdout], [], [], max(0, deadline - time.monotonic()))[0]:
                        break
                    chunk = os.read(proc.stdout.fileno(), 65536)
                    if not chunk:
                        break
                    pending += chunk
                while b'\n' in pending:
                    line, pending = pending.split(b'\n', 1)
                    if not line:
                        continue
                    message = json.loads(line)
                    if message.get('method') == 'session/request_permission':
                        native_seen = True
                        if mode == 'native':
                            if daemon_state:
                                deadline = time.monotonic() + 5
                                while not (pathlib.Path(daemon_state) / 'approval-ready').exists() and time.monotonic() < deadline:
                                    time.sleep(0.02)
                                if not (pathlib.Path(daemon_state) / 'approval-ready').exists():
                                    raise RuntimeError('remote approval was not offered')
                            elif not Fixture.request_arrived.wait(timeout=5):
                                raise RuntimeError('remote approval was not offered')
                            deny = next(option['optionId'] for option in message['params']['options'] if option['kind'] == 'reject_once')
                            send({'jsonrpc': '2.0', 'id': message['id'], 'result': {'outcome': {'outcome': 'selected', 'optionId': deny}}})
                    elif message.get('id') == ident:
                        return message
            raise RuntimeError(f'ACP response {ident} timed out')

        try:
            requests = [(1, 'initialize', {'protocolVersion': 1, 'clientCapabilities': {}, 'clientInfo': {'name': 'agentmast-check', 'version': '1.0'}}), (2, 'authenticate', {'methodId': 'gemini-api-key'}), (3, 'session/new', {'cwd': work, 'mcpServers': []})]
            for ident, method, params in requests:
                send({'jsonrpc': '2.0', 'id': ident, 'method': method, 'params': params})
                result = response(ident)
                if 'error' in result:
                    raise RuntimeError(f'{method} failed: {result["error"].get("code")}')
            session = result['result']['sessionId']
            send({'jsonrpc': '2.0', 'id': 4, 'method': 'session/prompt', 'params': {'sessionId': session, 'prompt': [{'type': 'text', 'text': 'Run the test command.'}]}})
            result = response(4)
            assert 'result' in result and native_seen
            if mode == 'native':
                time.sleep(1.2)  # Let the competing remote approval arrive after the IDE decision.
            if not daemon_state:
                assert len(Fixture.approvals) == 1
                assert Fixture.approvals[0]['cwd'] == work
                assert f'touch {work}/marker' in Fixture.approvals[0]['detail']['context']
            assert (pathlib.Path(work) / 'marker').exists() == (mode == 'remote')
            print(f'{mode}: real ACP permission and race passed')
        finally:
            proc.stdin.close()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.terminate()
                proc.wait(timeout=5)
finally:
    server.shutdown()
    server.server_close()
