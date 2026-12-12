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
    ring = page.locator("#home-travelling-halo")
    expect(ring.locator("canvas")).to_have_css("visibility", "visible")
    assert ring.evaluate("el => getComputedStyle(el).pointerEvents === 'none'")
    assert ring.locator("canvas").evaluate("""async canvas => {
      const start = canvas.toDataURL();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return canvas.toDataURL() !== start;
    }""")
    page.locator("#routing-demo > summary").click()
    page.evaluate("window.scrollTo(0,document.documentElement.scrollHeight)")
    expect(ring).to_have_attribute("data-docked", "true")
    brand = page.locator(".halo-nav-brand").bounding_box()
    dock = ring.bounding_box()
    assert abs((dock["x"] + dock["width"]/2) - (brand["x"] + brand["width"]/2)) < 2
    assert abs(dock["y"] - brand["y"]) < 4
    page.evaluate("window.scrollTo(0,0)")
    expect(ring).to_have_attribute("data-docked", "false")
    page.locator("#routing-demo > summary").click()
    page.emulate_media(reduced_motion="reduce")
    expect(ring.locator("canvas")).to_have_css("visibility", "hidden")
    assert "halo-logo.svg" in ring.evaluate("el => getComputedStyle(el).backgroundImage")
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
    page.goto(origin + "/")
    page.reload()
    expect(page.locator("#halo-loading")).to_be_hidden(timeout=7000)
    expect(page.locator("#home-prompt")).to_be_editable()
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
