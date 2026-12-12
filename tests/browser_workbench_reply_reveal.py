"""Check the progressive answer UI through a real Workbench submission."""
from functools import partial
from http.server import ThreadingHTTPServer
import json
import os
from pathlib import Path
import sys
from threading import Thread

from playwright.sync_api import sync_playwright

from browser_workbench_chat import FIXTURE, QuietHandler

REPLY = ("**Opening marker.** " + "Several words reveal in sequence. " * 24
         + r" A formula: $x^2$." + "\n\n| Key | Value |\n| --- | --- |\n| A | B |"
         + "\n\nFinal marker. 👩‍💻")

def verify(browser, base, width, motion, path="/workbench.html"):
    page = browser.new_page(viewport={"width": width, "height": 850},
                            has_touch=width < 600, is_mobile=width < 600,
                            reduced_motion=motion)
    page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(base + "/") else route.abort())
    fixture = FIXTURE.replace("request.provider==='gemini'?'Cloud answer':request.prompt.includes('Who are you?')?'Follow-up answer':'First answer'", json.dumps(REPLY))
    page.add_init_script("(" + fixture + ")();")
    page.goto(base + path)
    page.wait_for_function("() => runtimeInfo.runtime === 'local'")
    page.evaluate("""() => {
        installLocalTaskModels(['fixture:latest']);
        selectedSlots.primary='ollama:fixture:latest';
        renderSlotControls(); syncForm();
    }""")
    page.locator("#goal").fill("Explain how long answers display")
    page.locator("#run-button").click()
    answer = page.locator("#trace .assistant-content")
    if motion == "no-preference":
        page.wait_for_function("""() => {
            const result = document.querySelector('#trace .assistant-content');
            return result?.textContent.includes('Opening marker.') &&
                !result.textContent.includes('Final marker.');
        }""", timeout=3500)
        assert answer.locator("strong").count() == 1
    else:
        page.wait_for_function("() => !busy && selectedRun?.status === 'completed'")
        assert answer.get_attribute("aria-busy") is None
        assert "Final marker." in answer.inner_text()
    page.wait_for_function("""() => {
        const result = document.querySelector('#trace .assistant-content');
        return !busy && result && !result.hasAttribute('aria-busy') &&
            result.textContent.includes('Final marker. 👩‍💻');
    }""")
    answer.locator("math").first.wait_for(state="attached")
    assert answer.locator("math").count() == 1
    assert answer.get_by_role("columnheader", name="Value").is_visible()
    assert answer.inner_text().endswith("Final marker. 👩‍💻")
    assert page.evaluate("selectedRun.result") == REPLY
    page.evaluate("startNewChat({preserveView:true})")
    assert answer.count() == 0
    page.evaluate("navigate('history')")
    page.locator("#history").get_by_role("button", name="Open trace").last.click()
    assert "Final marker." in answer.inner_text()
    page.close()
    print(f"PASS {width}px motion={motion}: final reply, rich formatting, and instant history")

if __name__ == "__main__":
    root = Path(__file__).resolve().parents[1]
    sys.path.insert(0, str(root))
    import app

    with app.LocalHTTPServer(("127.0.0.1", 0), app.Handler) as desktop:
        desktop.desktop = True
        Thread(target=desktop.serve_forever, daemon=True).start()
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=os.getenv("HALO_TEST_CHROMIUM"))
            verify(browser, f"http://127.0.0.1:{desktop.server_port}", 1440, "no-preference", "/workbench")
            browser.close()
        desktop.shutdown()
    assets = root / "web"
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=assets)) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=os.getenv("HALO_TEST_CHROMIUM"))
            for width, motion in ((390, "no-preference"), (1440, "no-preference"), (390, "reduce")):
                verify(browser, f"http://127.0.0.1:{server.server_port}", width, motion)
            browser.close()
        server.shutdown()
