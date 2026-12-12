"""Core chat is the entry point; demos and advanced utilities are still reachable on demand."""
import os
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright, expect
from browser_public_release import StaticPageHandler


def check(browser, base, width):
    page = browser.new_page(viewport={"width": width, "height": 840}, reduced_motion="reduce")
    page.set_default_timeout(6000)
    page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(base + "/") else r.abort())
    page.goto(base + "/")
    expect(page.locator("#routing-demo")).not_to_have_attribute("open", "")
    expect(page.locator(".benchmark-ticket")).to_have_count(0)
    expect(page.locator(".budget-example")).to_have_count(0)
    expect(page.get_by_role("button", name="Run demo")).to_be_hidden()
    expect(page.locator("#home-prompt")).to_be_visible()

    page.goto(base + "/#routing-demo")
    expect(page.get_by_role("button", name="Run demo")).to_be_visible()
    page.get_by_role("button", name="Run demo").click()
    expect(page.locator(".screen-output")).to_have_text("Task completed. Model assessment passed.")

    page.goto(base + "/why-halo")
    expect(page.locator(".why-intro .minimal-actions a")).to_have_count(2)
    expect(page.get_by_role("heading", name="Monthly AI budget planner")).to_be_visible()
    expect(page.get_by_role("link", name="Compare subscriptions and API costs")).to_be_visible()
    expect(page.get_by_role("link", name="Compare models and usage")).to_be_visible()

    page.goto(base + "/workbench#models")
    expect(page.get_by_role("heading", name="Add models")).to_be_visible()
    expect(page.get_by_role("link", name="Check harness compatibility")).to_be_hidden()
    page.get_by_text("Developer diagnostics", exact=True).click()
    expect(page.get_by_role("link", name="Check harness compatibility")).to_be_visible()

    page.goto(base + "/workbench#compare")
    expect(page.get_by_role("heading", name="Compare routing policies")).to_be_visible()
    expect(page.locator("#benchmark-button")).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    page.close()
    print(f"PASS {width}px: focused Home and Why, deep-linked demo, retained cost comparison and optional compatibility")


if __name__ == "__main__":
    web = Path(__file__).resolve().parents[1] / "web"
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(StaticPageHandler, directory=web)) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        with sync_playwright() as p, p.chromium.launch(executable_path=os.getenv("HALO_TEST_CHROMIUM")) as browser:
            for width in (320, 1440):
                check(browser, f"http://127.0.0.1:{server.server_port}", width)
        server.shutdown()
