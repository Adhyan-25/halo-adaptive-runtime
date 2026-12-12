import json
import tempfile
import threading
import unittest
import urllib.request
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

import app
import providers


@contextmanager
def serving(server):
    with server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield server.server_port
        finally:
            server.shutdown()
            thread.join()


class RelayProgressTests(unittest.TestCase):
    def test_real_network_phases_and_response_are_separate(self):
        release = threading.Event()

        class Ollama(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers["Content-Length"]))
                release.wait(4)
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'{"message":{"content":"hello"},"done_reason":"length","eval_count":9}')

        with tempfile.TemporaryDirectory() as tmp, patch.object(app, "DATA", Path(tmp)), patch.object(app, "discover_local_model"), \
                serving(ThreadingHTTPServer(("127.0.0.1", 0), Ollama)) as upstream, \
                patch.object(providers, "OLLAMA_URL", f"http://127.0.0.1:{upstream}/api/chat"), \
                serving(app.create_server(0)) as port:
            request = urllib.request.Request(f"http://127.0.0.1:{port}/api/relay",
                data=json.dumps({"provider":"ollama","model":"qwen3:4b","prompt":"fixture","stage":"solve",
                                 "strict_zero_cost":True}).encode(),
                headers={"Content-Type":"application/json","Accept":"application/x-ndjson"})
            try:
                with urllib.request.urlopen(request, timeout=6) as response:
                    self.assertEqual(response.headers.get_content_type(), "application/x-ndjson")
                    phases = [json.loads(response.readline())["phase"] for _ in range(5)]
                    self.assertEqual(phases, ["accepted","connecting","connected","sending","waiting"])
                    release.set()
                    self.assertEqual(json.loads(response.readline())["phase"], "receiving")
                    result = json.loads(response.readline())["result"]
                    self.assertEqual(result["text"], "hello")
                    self.assertEqual(result["stop_reason"], "output-limit")
                    self.assertEqual(result["output_tokens"], 9)
            finally:
                release.set()
