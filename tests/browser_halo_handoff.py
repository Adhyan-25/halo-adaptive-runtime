"""A homepage prompt remains a same-tab draft until the user chooses to send it."""
from functools import partial
from http.server import ThreadingHTTPServer
import os
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright
from browser_public_release import StaticPageHandler


def check(browser, origin, width):
    page = browser.new_page(viewport={"width":width, "height":800})
    page.set_default_timeout(7000)
    draft = "Explain <example> & keep #this private.\nInclude a table."
    writes = []

    def guard(route):
        req = route.request
        if req.method != "GET":
            writes.append(req.url)
            return route.abort()
        if not req.url.startswith(origin + "/"):
            return route.abort()
        if "/api/" in req.url:
            return route.fulfill(json={"runtime":"hosted"})
        route.continue_()

    page.route("**/*", guard)
    page.goto(origin + "/")
    assert not page.locator("canvas, #halo-loading").count()
    page.locator("#home-prompt").fill(draft)
    page.locator("#home-draft button[type=submit]").click()
    expect(page).to_have_url(origin + "/workbench")
    page.wait_for_function("window.haloReady")
    expect(page.locator("#goal")).to_have_value(draft)
    assert page.evaluate("sessionStorage.getItem('halo-home-draft') === null")
    assert page.evaluate("!JSON.stringify(localStorage).includes('Explain <example>')")
    assert not writes, writes
    page.goto(origin + "/workbench")
    expect(page.locator("#goal")).to_have_value("")
    page.close()
    print(f"PASS {width}px draft handoff, no auto-send or repeat draft")


if __name__ == "__main__":
    handler = partial(StaticPageHandler, directory=Path(__file__).resolve().parents[1] / "web")
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        with pw.chromium.launch(executable_path=os.getenv("HALO_TEST_CHROMIUM")) as browser:
            for width in (320, 1280):
                check(browser, f"http://127.0.0.1:{server.server_port}", width)
        server.shutdown()
