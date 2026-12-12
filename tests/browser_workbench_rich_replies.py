"""Exercise reply rendering through the Workbench with synthetic model output."""
from functools import partial
from http.server import ThreadingHTTPServer
import json
import os
import sys
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright

from browser_workbench_chat import FIXTURE, QuietHandler

REPLY = r"""
The standard form is $ax^2 + bx + c = 0$, where $a \neq 0$.

### Quadratic formula
\[
x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}
\]

$$
\begin{bmatrix}1 & 2 \\ 3 & 4\end{bmatrix}
$$

| Model | Discriminant | Notes | Runtime | Status |
| :---- | -----------: | :---- | :------ | :----- |
| Demo | \(b^2 - 4ac\) | very long table entry for the mobile scroll container | Local | Ready |

$$x + y = 1$$

> A quote with **bold** and *emphasis*.

1. Top
   - Nested

```js
const price = "$5"; // $not_math$
```

It costs $5 or $10. An unknown formula: $\notARealCommand{x}$.

Safe [reference](https://example.com/math). [Unsafe](javascript:alert%281%29)
<img src="https://example.com/leak" onerror="alert(1)">
![No automatic external load](https://example.com/leak.png)

$\includegraphics{https://example.com/leak.svg}$
"""


def verify(browser, base, width, path="/workbench.html"):
    page = browser.new_page(viewport={"width": width, "height": 860},
                            is_mobile=width < 600, has_touch=width < 600, reduced_motion="reduce",
                            color_scheme="dark" if width < 600 else "light")
    # Inspect the exact copy payload without OS newline conversions or clipboard writes.
    page.add_init_script("navigator.clipboard.writeText = async text => { window.copiedReply = text; };")
    external = []
    def route_request(route):
        if route.request.url.startswith(base + "/"):
            route.continue_()
        else:
            external.append(route.request.url)
            route.abort()
    page.route("**/*", route_request)
    fixture = FIXTURE.replace("request.provider==='gemini'?'Cloud answer':request.prompt.includes('Who are you?')?'Follow-up answer':'First answer'", json.dumps(REPLY))
    if width == 390:
        page.add_init_script("localStorage.setItem('halo-theme','dark')")
    page.add_init_script("(" + fixture + ")();")
    page.goto(base + path)
    assert page.locator("html").get_attribute("data-theme") == ("dark" if width == 390 else "light")
    page.wait_for_function("runtimeInfo.runtime === 'local'")
    page.evaluate("""() => {
      installLocalTaskModels(['fixture:latest']);
      routingPool['ollama:fixture:latest']={enabled:true};
      selectedSlots.primary='ollama:fixture:latest';
      form.elements.policy.value='local';
      renderSlotControls();syncForm();
    }""")

    def send(prompt):
        page.locator("#goal").fill(prompt)
        page.locator("#run-button").click()
        page.wait_for_function("!busy && selectedRun?.status === 'completed'")

    assert page.evaluate("typeof window.katex === 'undefined'")
    send("What is a quadratic equation?")
    answer = page.locator("#trace .assistant-content")
    answer.locator("math").first.wait_for(state="attached")
    assert answer.locator("math").count() >= 5, "Inline/display equations must render as MathML, not raw LaTeX"
    assert answer.locator("math mfrac").count() == 1
    assert answer.locator("math mtable").count() == 1, "Render matrix cells as real MathML"
    assert answer.locator("math mtable mtr").count() == 2
    assert answer.get_by_role("columnheader", name="Discriminant").is_visible()
    assert answer.get_by_role("cell", name="Demo").is_visible()
    assert answer.locator("blockquote strong").inner_text() == "bold"
    assert answer.locator("ol li ul li").inner_text() == "Nested"
    assert '$not_math$' in answer.locator("pre").inner_text()
    assert "$5 or $10" in answer.inner_text()
    assert r"$\notARealCommand{x}$" in answer.inner_text()
    assert answer.locator("a").count() == 1 and answer.get_by_role("link", name="reference").is_visible()
    assert answer.locator("img, svg, script, [onerror], [href^='javascript:']").count() == 0
    assert not any("example.com" in url for url in external)
    page.locator("#trace").get_by_role("button", name="Copy response", exact=True).click()
    assert page.evaluate("window.copiedReply") == page.evaluate("selectedRun.result")
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    if width == 320:
        assert answer.locator(".assistant-table").evaluate("(el) => el.scrollWidth > el.clientWidth")
    if os.getenv("HALO_TEST_SCREENSHOTS"):
        answer.screenshot(path=os.path.join(os.environ["HALO_TEST_SCREENSHOTS"], f"rich-reply-{width}.png"))
    send("Another example")
    assert page.locator("#previous-turns math mfrac").count() == 1
    assert page.locator("#previous-turns").get_by_role("columnheader", name="Discriminant").is_visible()
    page.close()
    print(f"PASS {width}px math, matrices, tables, Markdown, raw copy and prior turns")


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[1]
    assets = root / "web"
    sys.path.insert(0, str(root))
    import app

    # Use the actual asset allowlist and strict local CSP for the desktop-shaped run.
    with app.LocalHTTPServer(("127.0.0.1", 0), app.Handler) as desktop:
        desktop.desktop = True
        Thread(target=desktop.serve_forever, daemon=True).start()
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=os.getenv("HALO_TEST_CHROMIUM"))
            verify(browser, f"http://127.0.0.1:{desktop.server_port}", 1440, "/workbench")
            browser.close()
        desktop.shutdown()
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=assets)) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=os.getenv("HALO_TEST_CHROMIUM"))
            for width in (320, 390, 1440):
                verify(browser, f"http://127.0.0.1:{server.server_port}", width)
            browser.close()
        server.shutdown()
