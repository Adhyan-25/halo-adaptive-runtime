"""Credential-free browser smoke for HALO's public page assets.

No keys, accounts, downloads, provider requests, or server-side API actions.
Set HALO_TEST_CHROMIUM to the local Chromium executable.
"""
import os
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

class PreviewServer(ThreadingHTTPServer):
    # Chromium requests the Workbench scripts and styles in a burst.
    request_queue_size = 32


PAGES = {
    "/": "How can HALO help?",
    "/guide": "Setup guide",
    "/why-halo": "One assistant. Your choice of models.",
    "/workbench": "How can HALO help?",
    "/harness.html": "Model compatibility",
    "/effort.html": "Reasoning effort explorer",
    "/plan-comparison.html": "AI plans & API costs",
    "/account": "Your HALO account",
    "/admin": "Admin",
}


def verify(browser, width, height, theme, origin):
    page = browser.new_page(viewport=dict(width=width, height=height),
                            is_mobile=width < 500, has_touch=width < 500,
                            color_scheme=theme, reduced_motion="reduce",
                            service_workers="block")
    page.add_init_script(f"try {{ localStorage.setItem('halo-theme', '{theme}'); }} catch {{}}")
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def guard(route):
        req = route.request
        url = urlsplit(req.url)
        if f"{url.scheme}://{url.netloc}" != origin or req.method != "GET":
            return route.abort()
        if url.path == "/api/relay":
            return route.fulfill(json={"runtime": "hosted"})
        if url.path.startswith("/api/"):
            return route.fulfill(status=503, json={"error": "API not exercised by release smoke."})
        route.continue_()

    page.route("**/*", guard)

    try:
        for path, title in PAGES.items():
            response = page.goto(f"{origin}{path}",
                                 wait_until="domcontentloaded", timeout=25000)
            assert response and response.ok, (path, response.status if response else None)
            expect(page.get_by_role("heading", name=title, exact=True)).to_be_visible(timeout=10000)
            bounds = page.evaluate("""() => ({
                wide: document.documentElement.scrollWidth,
                viewport: window.innerWidth,
            })""")
            assert bounds["wide"] <= bounds["viewport"] + 1, (path, width, theme, bounds)

            if path in ("/", "/why-halo", "/guide"):
                assert page.locator("html").get_attribute("data-theme") == theme
                header = page.locator(".halo-header")
                controls = header.locator(".halo-nav-brand, .nav a:visible, .halo-nav-actions > :visible")
                for control in controls.all():
                    box = control.bounding_box()
                    assert box and min(box["width"], box["height"]) >= 44, (path, width, theme, box)
                    assert 0 <= box["x"] <= box["x"] + box["width"] <= width + 1
                page.keyboard.press("Tab")
                expect(page.get_by_role("link", name="Skip to content")).to_be_focused()
                page.keyboard.press("Tab")
                expect(header.locator(".halo-nav-brand")).to_be_focused()
                assert header.locator(".halo-nav-brand").evaluate(
                    """el => getComputedStyle(el).outlineStyle === 'solid' &&
                             parseFloat(getComputedStyle(el).outlineWidth) >= 2""")

            if path == "/":
                expect(page.locator("#home-prompt")).to_be_in_viewport()
                page.locator("#routing-demo > summary").focus()
                page.keyboard.press("Enter")
                assert page.locator("#routing-demo").evaluate("el => el.open")
                page.locator("#dispatch").click()
                expect(page.locator(".screen-output")).to_have_text(
                    "Task completed. Model assessment passed.", timeout=10000)
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
            elif path == "/guide":
                row = page.locator(".minimal-list > .minimal-disclosure > summary").nth(1)
                row.focus()
                page.keyboard.press("Enter")
                assert row.evaluate("el => el.parentNode.open")
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
            elif path == "/workbench":
                page.wait_for_function("window.haloReady", timeout=10000)
                page.get_by_role("button", name="Add models", exact=True).click()
                title = page.get_by_role("heading", name="Add models", exact=True)
                expect(title).to_be_focused()
                page.goto(f"{origin}/guide", wait_until="domcontentloaded")
                page.goto(f"{origin}/workbench#models", wait_until="domcontentloaded")
                expect(title).to_be_visible()
                page.wait_for_function("""() => {
                    const bar = document.querySelector('.halo-header').getBoundingClientRect();
                    const title = document.querySelector('#model-library-title').getBoundingClientRect();
                    return title.top >= bar.bottom && title.bottom <= innerHeight;
                }""")
            elif path == "/harness.html":
                page.get_by_role("button", name="Check sample").click()
                expect(page.locator("#harness-fixture-result")).to_contain_text("not a model")
            assert not errors, (path, width, theme, errors)
            print(f"PASS {path} at {width}x{height} ({theme})", flush=True)
    finally:
        page.close()


def main():
    web = Path(__file__).resolve().parents[1] / "web"
    with PreviewServer(("127.0.0.1", 0), partial(StaticPageHandler, directory=web)) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            run_matrix(f"http://127.0.0.1:{server.server_port}")
        finally:
            server.shutdown()


class StaticPageHandler(SimpleHTTPRequestHandler):
    def do_GET(self):
        path = urlsplit(self.path).path
        if path in ("/guide", "/why-halo", "/workbench", "/account", "/admin"):
            self.path = path + ".html"
        super().do_GET()

    def log_message(self, *_):
        pass


def run_matrix(origin):
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            executable_path=os.getenv("HALO_TEST_CHROMIUM") or None, args=["--no-sandbox"])
        try:
            for width, height in ((320, 600), (390, 844), (1280, 840)):
                for theme in ("light", "dark"):
                    verify(browser, width, height, theme, origin)
        finally:
            browser.close()


if __name__ == "__main__":
    main()
