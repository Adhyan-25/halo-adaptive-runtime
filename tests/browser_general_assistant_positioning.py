"""Check general-assistant welcome and preserved Source mode on HALO's actual local server."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from unittest.mock import patch
from playwright.sync_api import sync_playwright
from browser_workbench_chat_privacy import app, fake_relay, SETTINGS


def verify(browser, base, width, desktop):
    page = browser.new_page(viewport={"width": width, "height": 820}, reduced_motion="reduce")
    page.set_default_timeout(4000)
    page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(base + "/") else route.abort())
    page.goto(base + "/")
    assert "How can HALO help?" in page.locator("#hero-title").inner_text()
    page.screenshot(path=f"/tmp/halo-brief-copy-home-{width}-{desktop}.png")
    page.locator(".hero-actions").get_by_role("link", name="Try Workbench").click()
    page.wait_for_url(base + "/workbench")
    page.locator("#goal").wait_for()
    assert page.get_by_role("heading", name="How can HALO help?").is_visible()
    assert page.locator(".welcome").get_by_text("Ask a question, work through code, or learn something new.").is_visible()
    assert page.locator("#goal").input_value() == ""
    assert page.locator("#goal").get_attribute("placeholder") == "Ask HALO anything…"
    assert page.locator("#document-source-mode").is_hidden()
    page.screenshot(path=f"/tmp/halo-brief-copy-workbench-{width}-{desktop}.png")
    page.locator("#composer-tools summary").click()
    assert page.get_by_role("button", name="Attach files").is_visible()
    page.locator("#attach-document-file").set_input_files({
        "name": "fixture.txt", "mimeType": "text/plain", "buffer": b"The deadline is Tuesday.",
    })
    page.locator("#document-source-mode").wait_for()
    assert page.locator("#document-source-mode").is_checked()
    assert page.evaluate("innerWidth === document.documentElement.scrollWidth")

    page.goto(base + "/why-halo")
    assert "assistant" in page.locator("#why-title").inner_text()
    assert "documents" in page.locator("#capabilities").inner_text()
    page.goto(base + "/guide")
    page.locator("#topic-first-task > summary").click()
    assert "Python" in page.locator("#first-task").inner_text()
    assert "study plan" in page.locator("#first-task").inner_text()
    assert page.evaluate("innerWidth === document.documentElement.scrollWidth")
    page.close()
    print(f"PASS {width}px, Desktop runtime {desktop}: Home to blank Workbench, optional Source mode, explanatory Why and broad Guide examples")


if __name__ == "__main__":
    with TemporaryDirectory(prefix="halo-assistant-copy-") as directory, \
        patch.object(app, "DATA", Path(directory)), patch.object(app, "discover_local_model"), \
        patch.object(app, "settings", return_value=SETTINGS), patch.object(app, "server_providers", return_value={}), \
        patch.object(app, "relay_stage", side_effect=fake_relay), patch.object(app.Handler, "log_message"):
        with app.create_server(0) as server, sync_playwright() as playwright:
            Thread(target=server.serve_forever, daemon=True).start()
            browser = playwright.chromium.launch(executable_path=os.getenv("HALO_TEST_CHROMIUM"))
            try:
                for desktop in (False, True):
                    server.desktop = desktop
                    for width in (320, 1440):
                        verify(browser, f"http://127.0.0.1:{server.server_port}", width, desktop)
            finally:
                browser.close()
                server.shutdown()
