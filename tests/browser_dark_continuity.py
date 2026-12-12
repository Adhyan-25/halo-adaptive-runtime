"""Shared dark colors and desktop-only caption sync; never calls native Windows."""
from contextlib import nullcontext
import io
import os
import sys
from statistics import median
import tempfile
from pathlib import Path
from threading import Thread
from unittest.mock import patch

from PIL import Image
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import app


def verify(browser, server, width, native):
    calls = []
    server.desktop = native
    server.desktop_appearance = lambda theme: calls.append(theme) or True
    origin = f"http://127.0.0.1:{server.server_port}"
    with browser.new_context(viewport={"width": width, "height": 860}, color_scheme="dark",
                             reduced_motion="reduce") as context:
        page = context.new_page()
        page.add_init_script("if (!localStorage.getItem('halo-theme')) localStorage.setItem('halo-theme', 'dark');")
        page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(origin + "/") else route.abort())
        for path in ("/", "/workbench", "/guide"):
            before = len(calls)
            page.goto(origin + path)
            expect(page.locator("html")).to_have_attribute("data-theme", "dark")
            assert page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--paper').trim()") == "#1c1c1b"
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
            header = page.locator(".halo-header")
            assert page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--ink').trim()") == "#f6f5f1"
            if path == "/":
                header_height = round(header.bounding_box()["height"])
                full = page.screenshot(path=f"/tmp/halo-dark-{width}.png" if native else None)
                im = Image.open(io.BytesIO(full)).convert("RGB")
                def neutral_band(start):
                    colors = [im.getpixel((7, y)) for y in range(start, start + 12)]
                    return tuple(median(color[channel] for color in colors) for channel in range(3))
                nav = neutral_band(header_height - 21)
                hero = neutral_band(header_height + 12)
                assert max(abs(a-b) for a, b in zip(nav, hero)) <= 3, (width, native, nav, hero)
            switch = page.get_by_role("button", name="Switch to light theme").first
            with page.expect_response("**/api/desktop-appearance") if native else nullcontext():
                switch.click()
            expect(page.locator("html")).to_have_attribute("data-theme", "light")
            assert page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--paper').trim()") == "#fcfbf9"
            with page.expect_response("**/api/desktop-appearance") if native else nullcontext():
                page.get_by_role("button", name="Switch to dark theme").first.click()
            if native:
                assert calls[before:] == ["dark", "light", "dark"], (path, calls[before:])
                if path == "/":
                    with page.expect_response("**/api/desktop-appearance"):
                        page.emulate_media(forced_colors="active")
                    assert calls[-1] == "light"
                    with page.expect_response("**/api/desktop-appearance"):
                        page.emulate_media(forced_colors="none")
                    assert calls[-1] == "dark"
            else:
                assert calls == []
    print(f"PASS dark continuity and light toggle at {width}px; desktop={native}", flush=True)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp, patch.object(app, "DATA", Path(tmp)), patch.object(app, "discover_local_model"), sync_playwright() as p:
        with app.create_server(0) as server:
            Thread(target=server.serve_forever, daemon=True).start()
            try:
                with p.chromium.launch(executable_path=os.getenv("HALO_TEST_CHROMIUM") or None, args=["--no-sandbox"]) as browser:
                    for width in (390, 1440):
                        for native in (False, True):
                            verify(browser, server, width, native)
            finally:
                server.shutdown()
