"""Optional Chromium check: the composer fits in the first viewport; demo stays reachable."""
import os
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


if __name__ == "__main__":
    web = Path(__file__).resolve().parents[1] / "web"
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=web)) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_port}"
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=os.getenv("HALO_TEST_CHROMIUM") or None, args=["--no-sandbox"])
            for width, height in ((320, 600), (390, 844), (430, 900), (760, 830)):
                page = browser.new_page(viewport=dict(width=width, height=height),
                                        has_touch=True, is_mobile=True, reduced_motion="reduce")
                page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(base + "/") else route.abort())
                page.goto(base + "/")
                page.locator("#home-prompt").wait_for()
                boxes = page.evaluate("""() => ({
                    fold: innerHeight, composer: document.querySelector('#home-draft').getBoundingClientRect().bottom,
                    overflow: document.documentElement.scrollWidth - innerWidth,
                })""")
                assert boxes["composer"] <= boxes["fold"] and boxes["overflow"] == 0, (width, height, boxes)
                assert page.locator("a#home-workbench").is_visible()
                page.goto(base + "/#routing-demo")
                page.wait_for_function("""() => {
                    const el = document.querySelector('#routing-demo');
                    const top = el.getBoundingClientRect().top;
                    return top >= 0 && top < innerHeight;
                }""")
                assert page.get_by_role("button", name="Run demo").is_visible()
                print(f"PASS clear first screen and reachable demo at {width}x{height}", flush=True)
                page.close()
            browser.close()
        server.shutdown()
