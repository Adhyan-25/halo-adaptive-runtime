"""Workbench -> real Pi subprocess -> synthetic loopback Ollama -> edited file."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import base64
import os
from pathlib import Path
import tempfile
import time
import subprocess
from threading import Thread
from unittest.mock import patch

import app
import pi_document
from playwright.sync_api import expect, sync_playwright


def wait_for(page, condition):
    end = time.monotonic() + 25
    while time.monotonic() < end:
        if page.evaluate(condition):
            return
        page.wait_for_timeout(100)
    raise AssertionError(condition)


class Daemon(BaseHTTPRequestHandler):
    capabilities = ["tools", "vision"]

    def log_message(self, *_):
        pass
    def answer(self,payload):
        raw=json.dumps(payload).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type","application/json")
        self.send_header("Content-Length",str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)
    def do_GET(self):
        assert self.path=="/api/tags"
        self.answer({"models":[{"name":"fixture:latest","digest":"a"*64,"size":4567}]})
    def do_POST(self):
        body=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path=="/api/show":
            assert body["model"]=="fixture:latest"
            return self.answer({"capabilities":self.capabilities,"model_info":{}})
        assert self.path=="/api/chat"
        assert body["model"]=="fixture:latest"
        history=body["messages"]
        assert history[0]["role"]=="system"
        assert all("old ordinary chat" not in msg["content"] for msg in history)
        if any(m.get("images") for m in history):
            assert history[1]["images"][0].startswith("iVBOR")
            return self.answer({"model":"fixture:latest","done":True,"message":{"role":"assistant","content":"Image received"}})
        if any(tool["function"]["name"]=="read_document" for tool in body["tools"]):
            if history[-1]["role"]=="tool":
                assert "Synthetic garden" in history[-1]["content"]
                return self.answer({"model":"fixture:latest","done":True,"message":{"role":"assistant","content":"Garden found"}})
            name,args="read_document",{"offset":0}
        elif body["tools"][0]["function"]["name"]=="calculate":
            if history[-1]["role"]=="tool":
                assert "42" in history[-1]["content"]
                return self.answer({"model":"fixture:latest","done":True,"message":{"role":"assistant","content":"42"}})
            name,args="calculate",{"operation":"multiply","a":6,"b":7}
        elif history[-1]["role"]=="tool":
            assert history[-1]["content"]=="# Draf"
            name,args="propose_document_edit",{"text":"# Draft"}
        else:
            assert all("# Draf" not in msg["content"] for msg in history)
            name,args="read_approved_excerpt",{"id":"attachment"}
        self.answer({"model":"fixture:latest","done":True,"message":{"role":"assistant","content":"",
          "tool_calls":[{"function":{"name":name,"arguments":args}}]}})


if __name__=="__main__":
    # Redirect only the test sidecar to an ephemeral fixture port, leaving installed Ollama untouched.
    run_process = subprocess.run
    def fixture_process(command, **kwargs):
        preload = Path(folder) / "fixture.mjs"
        preload.write_text(
            'const send = globalThis.fetch; globalThis.fetch = (url, init) => {'
            'if (new URL(url).origin !== "http://127.0.0.1:11434") throw new Error();'
            f'return send("http://127.0.0.1:{stub.server_port}" + new URL(url).pathname, init);'
            '};', encoding="utf-8")
        return run_process([command[0], "--import", preload.as_uri(), *command[1:]], **kwargs)

    config={"local_model":"fixture:latest","local_models":["fixture:latest"],"local_model_versions":{"fixture:latest":"sha256:"+"a"*64}}
    with tempfile.TemporaryDirectory() as folder, patch.object(app,"DATA",Path(folder)), \
         patch.object(app,"settings",return_value=config), patch.object(app,"discover_local_model"), \
         patch.object(app.Handler,"log_message"), patch.dict(os.environ,{"HALO_PI_DOCUMENT_PREVIEW":"1"}), \
         ThreadingHTTPServer(("127.0.0.1",0),Daemon) as stub, patch.object(pi_document.subprocess,"run",fixture_process), app.create_server(0) as main, sync_playwright() as pw:
        for s in (stub,main):
            Thread(target=s.serve_forever,daemon=True).start()
        browser=pw.chromium.launch(executable_path=os.getenv("HALO_TEST_CHROMIUM"))
        for width in (320,1440):
            page=browser.new_page(viewport={"width":width,"height":860},accept_downloads=True)
            origin=f"http://127.0.0.1:{main.server_port}"
            page.route("**/*",lambda route:route.continue_() if route.request.url.startswith(origin+"/") else route.abort())
            page.goto(origin+"/workbench")
            wait_for(page, "runtimeInfo.pi_document_preview===true && historyBackendReady")
            page.evaluate("pickComposerRoute('ollama:fixture:latest')")
            page.locator("#attach-document-file").set_input_files(
                {"name":"notes.md","mimeType":"text/markdown","buffer":b"# Draf"})
            page.get_by_role("radio",name="Edit document").check()
            page.locator("#goal").fill("Correct the title")
            page.locator("#run-button").click()
            result=page.locator("#document-result")
            expect(result.get_by_text("# Draft",exact=True)).to_be_visible(timeout=20000)
            with page.expect_download() as d:
                result.get_by_role("button",name="Download edited copy").click()
            assert d.value.suggested_filename=="notes-edited.md"
            assert Path(d.value.path()).read_text(encoding="utf-8")=="# Draft"
            assert page.evaluate("runs.length")==0
            page.close()
            print(f"PASS {width}px: browser -> Python -> Pi -> native loopback tool round-trip -> edited copy")
        page=browser.new_page()
        page.route("**/*",lambda route:route.continue_() if route.request.url.startswith(origin+"/") else route.abort())
        page.goto(origin+"/workbench")
        wait_for(page, "runtimeInfo.pi_agent===true && historyBackendReady")
        page.evaluate("pickComposerRoute('ollama:fixture:latest')")
        page.locator("#goal").fill("/agent Calculate 6 times 7")
        page.evaluate("openPreflight()")
        assert "five tool calls" in page.locator("#preflight-content").inner_text()
        page.evaluate("document.querySelector('#preflight').close()")
        page.locator("#run-button").click()
        wait_for(page, "!busy && selectedRun?.result==='42'")
        assert page.evaluate("selectedRun.steps[0].agent.toolCalls===1 && selectedRun.steps[0].agent.modelCalls===2")
        assert page.evaluate("selectedRun.goal.startsWith('/agent ') && chatTurns.at(-1).goal===selectedRun.goal")
        print("PASS desktop /agent -> real Pi -> synthetic calculator round trip")
        assert page.evaluate("""async () => {
          const probe = await fetch('/api/pi-agent',{method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({vision:true,candidates:[
              {modelId:'fixture:latest',expectedDigest:'sha256:'+'a'.repeat(64)},
              {modelId:'missing:latest',expectedDigest:'sha256:'+'b'.repeat(64)}
            ]})});
          return (await probe.json()).eligible;
        }""")==["fixture:latest"]
        saved = page.evaluate("runs.length")
        page.locator("#attach-document-file").set_input_files(
            {"name":"notes.md","mimeType":"text/markdown","buffer":b"Synthetic garden"})
        page.get_by_role("radio",name="Local Pi agent").check()
        page.locator("#goal").fill("Read the attached text")
        page.locator("#run-button").click()
        expect(page.locator("#document-result")).to_contain_text("Garden found",timeout=20000)
        page.locator("#remove-document").click()
        png=base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
        with patch.object(Daemon, "capabilities", ["tools"]):
            page.locator("#attach-document-file").set_input_files({"name":"fixture.png","mimeType":"image/png","buffer":png})
            expect(page.locator("#attachment-status")).to_contain_text("vision and tools",timeout=20000)
            page.locator("#goal").fill("/agent Describe this image")
            page.locator("#run-button").click()
            expect(page.locator("#image-result")).to_contain_text("ollama pull",timeout=20000)
            assert page.evaluate("runs.length")==saved
            page.locator("#attached-image-preview button").click()
        page.locator("#attach-document-file").set_input_files({"name":"fixture.png","mimeType":"image/png","buffer":png})
        page.locator("#goal").fill("/agent Describe this image")
        page.locator("#run-button").click()
        expect(page.locator("#image-result")).to_contain_text("Image received",timeout=20000)
        assert page.evaluate("runs.length")==saved
        print("PASS unsaved local Pi document and image runs")
        browser.close()
        for s in (stub,main):
            s.shutdown()
