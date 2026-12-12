"""Local-only browser regression for the Workbench sidebar and saved chat playback."""
from functools import partial
from http.server import ThreadingHTTPServer
import os
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright

from browser_workbench_chat import FIXTURE, QuietHandler


def verify(browser, base, width):
    mobile = width <= 760
    page = browser.new_page(viewport={"width": width, "height": 860}, has_touch=mobile,
                            is_mobile=mobile, reduced_motion="reduce")
    page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(base + "/") else route.abort())
    page.add_init_script("(" + FIXTURE + ")();" + """
      window.savedRuns = [];
      const mockFetch = window.fetch;
      window.fetch = (url, options) => {
        if (url === '/api/history/clear' && JSON.parse(options.body).confirmation === 'delete-all-history')
          return Promise.resolve(Response.json({ok:true}));
        if (url === '/api/record') savedRuns.push(JSON.parse(options.body));
        return mockFetch(url, options);
      };
    """)
    page.goto(base + "/workbench.html")
    page.wait_for_function("runtimeInfo.runtime === 'local'")
    local_selection = """() => {
      installLocalTaskModels(['fixture:latest']);
      routingPool['ollama:fixture:latest']={enabled:true};
      selectedSlots.primary='ollama:fixture:latest';
      form.elements.policy.value='local';
      renderSlotControls();syncForm();
    }"""
    page.evaluate(local_selection)

    def send(message):
        page.locator("#goal").fill(message)
        page.locator("#run-button").click()
        page.wait_for_function("!busy && selectedRun?.status === 'completed'")

    def open_sidebar():
        if mobile and not page.locator("#workbench-menu").evaluate("e => e.open"):
            page.locator("#workbench-menu-open").click()
        assert page.locator("#chat-sidebar").is_visible()
        assert page.locator("#chat-sidebar").count() == 1

    open_sidebar()
    assert page.locator("#sidebar-new-chat").is_visible()
    assert page.locator("#chat-list").get_by_text("No saved chats yet").is_visible()
    if mobile:
        assert page.locator("#chat-sidebar-toggle").is_hidden()
        page.keyboard.press("Escape")
        assert not page.locator("#workbench-menu").evaluate("e => e.open")
    else:
        assert page.locator("#new-chat").is_hidden()
        page.locator("#chat-sidebar-toggle").click()
        assert page.locator("#chat-sidebar").is_hidden()
        page.locator("#chat-sidebar-toggle").click()
        assert page.locator("#chat-sidebar").is_visible()

    send("Hi")
    send("Who are you?")
    assert page.evaluate("runs[0].conversation_id === runs[1].conversation_id")
    assert page.evaluate("runs[0].conversation_title === 'Hi'")
    assert page.evaluate("savedRuns.length === 2 && savedRuns.every(run => run.conversation_id === runs[0].conversation_id && !Object.hasOwn(run, 'conversation_title'))")
    page.evaluate("mergeRuns(savedRuns)")
    assert page.evaluate("runs[0].conversation_id === runs[1].conversation_id && Boolean(runs[0].conversation_id)")
    assert page.evaluate("calls.length") == 3
    assert page.evaluate("JSON.parse(calls[1].prompt.split(String.fromCharCode(10))[1]).prior_turns[0].user") == "Hi"
    open_sidebar()
    assert page.locator("#chat-list .saved-chat-row").count() == 1

    # Rename is an independent keyboard action, not a click on the archived chat.
    summary = page.locator(".saved-chat-actions > summary", has_text="⋯")
    summary.focus()
    page.keyboard.press("Enter")
    rename = page.get_by_role("button",name="Rename chat: Hi")
    rename.focus()
    page.keyboard.press("Enter")
    editor = page.get_by_role("dialog",name="Rename chat")
    name = editor.get_by_label("Chat name")
    assert name.input_value() == "Hi"
    name.fill("   ")
    name.press("Enter")
    assert editor.is_visible()
    assert not name.evaluate("el => el.validity.valid")
    name.fill("  Project   <alpha> & notes  ")
    name.press("Enter")
    assert editor.is_hidden()
    label = "Project <alpha> & notes"
    assert page.locator("#chat-list .saved-chat-row > span").all_inner_texts() == [label]
    assert page.locator("#chat-list alpha").count() == 0
    page.wait_for_function("label => document.activeElement?.getAttribute('aria-label') === label", arg=f"Chat actions: {label}")
    page.keyboard.press("Enter")
    rename = page.get_by_role("button",name=f"Rename chat: {label}")
    rename.press("Enter")
    name.fill("Discard me")
    name.press("Escape")
    assert editor.is_hidden()
    assert page.locator("#chat-list .saved-chat-row > span").all_inner_texts() == [label]
    if mobile:
        assert page.locator("#workbench-menu").evaluate("e => e.open")
        page.keyboard.press("Escape")
    send("Who are you?")
    assert page.evaluate("(title) => runs.length === 3 && runs.every(run => run.conversation_title === title)",label)
    assert page.evaluate("(title) => calls.every(call => !call.prompt.includes(title)) && savedRuns.every(run => !Object.hasOwn(run, 'conversation_title'))", label)

    # Revisiting the site does not turn the old chat into active model context.
    page.reload()
    page.wait_for_function("runtimeInfo.runtime === 'local'")
    page.evaluate(local_selection)
    open_sidebar()
    assert page.locator("#chat-list .saved-chat-row > span").all_inner_texts() == [label]
    page.locator("#chat-list .saved-chat-row").first.click()
    assert page.locator("#chat-context-note").get_by_text("Saved chat · read-only",exact=False).is_visible()
    assert page.locator("#previous-turns").get_by_text("Hi", exact=True).is_visible()
    assert page.locator("#trace").get_by_text("Follow-up answer", exact=True).is_visible()
    assert page.evaluate("calls.length") == 0
    if mobile:
        assert not page.locator("#workbench-menu").evaluate("e => e.open")
    send("Independent question")
    assert page.evaluate("calls.length === 2 && calls.every(call => !call.prompt.includes('prior_turns'))")
    assert page.evaluate("runs[0].conversation_id !== runs[1].conversation_id")
    open_sidebar()
    assert page.locator("#chat-list .saved-chat-row > span").all_inner_texts() == ["Independent question", label]

    # Old ungrouped records remain distinct, and can be opened without fabricating chats.
    page.evaluate("""mergeRuns([{id:'legacy-fixture',goal:'Legacy run',result:'Saved older turn',
      status:'completed',policy:'local',created_at:'2000-01-01T00:00:00Z'}]);""")
    assert page.locator("#chat-list").get_by_text("Earlier individual runs").is_visible()
    assert page.locator("#chat-list .saved-chat-row").count() == 3
    assert page.evaluate("innerWidth === document.documentElement.scrollWidth")
    page.screenshot(path=f"/tmp/halo-chat-sidebar-{width}.png")
    page.locator("#sidebar-new-chat").focus()
    page.keyboard.press("Enter")
    assert page.evaluate("document.activeElement.id") == "goal"
    assert page.locator("#previous-turns").is_hidden()
    assert page.locator("#trace").is_hidden()
    assert page.evaluate("runs.length") == 5
    page.evaluate("navigate('history')")
    assert page.locator("#history-content").get_by_text("Who are you?",exact=True).count() == 2
    page.locator("#clear-history").click()
    page.locator("#confirm-delete-history").click()
    open_sidebar()
    assert page.locator("#chat-list").get_by_text("No saved chats yet").is_visible()
    assert page.evaluate("loadLocalRuns().length") == 0
    page.close()
    print(f"PASS {width}px: one sidebar, local grouping across reload, read-only playback, legacy rows, keyboard New chat and rename")


def verify_background(browser, base, width):
    mobile = width <= 760
    page = browser.new_page(viewport={"width": width, "height": 860}, has_touch=mobile,
                            is_mobile=mobile, reduced_motion="reduce")
    page.set_default_timeout(4000)
    page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(base + "/") else r.abort())
    page.add_init_script("(" + FIXTURE + ")();" + """
      const mockFetch = window.fetch;
      window.fetch = (url, options) => {
        const reply = mockFetch(url, options);
        if (url === '/api/relay' && options?.method === 'POST' &&
            JSON.parse(options.body).stage === 'solve' && options.body.includes('Who are you?'))
          return new Promise(resolve => { window.finishBackground = () => resolve(reply); });
        return reply;
      };
    """)
    page.goto(base + "/workbench.html")
    page.wait_for_function("runtimeInfo.runtime === 'local'")
    page.evaluate("""() => {
      selectedSlots.primary='ollama:fixture:latest';
      routingPool['ollama:fixture:latest']={enabled:true};
      form.elements.policy.value='local'; renderSlotControls(); syncForm();
    }""")
    def open_sidebar():
        if mobile and not page.locator("#workbench-menu").evaluate("e => e.open"):
            page.locator("#workbench-menu-open").click()

    page.evaluate("""mergeRuns([{id:'other-fixture',conversation_id:'other-fixture',
      conversation_title:'Other saved chat',goal:'Old prompt',result:'Old answer',
      status:'completed',policy:'local',created_at:'2000-01-01T00:00:00Z'}]);""")
    page.locator("#goal").fill("Who are you?")
    page.locator("#run-button").click()
    page.wait_for_function("typeof window.finishBackground === 'function'")
    open_sidebar()
    page.locator(".saved-chat-row").filter(has_text="Other saved chat").click()
    page.locator("#trace").get_by_text("Old answer", exact=True).wait_for()
    assert page.locator("#crt-rail").is_hidden()
    assert page.locator("#run-button").is_disabled()
    open_sidebar()
    page.get_by_role("button",name="Who are you?",exact=False).click()
    assert page.locator("#crt-rail").is_visible()
    open_sidebar()
    page.locator(".saved-chat-row").filter(has_text="Other saved chat").click()
    page.evaluate("finishBackground()")
    page.wait_for_function("!busy && runs.some(r => r.result === 'Follow-up answer')")
    assert page.locator("#trace").get_by_text("Old answer", exact=True).is_visible()
    assert page.locator("#trace").get_by_text("Follow-up answer", exact=True).count() == 0
    open_sidebar()
    page.get_by_role("button",name="Who are you? Reply ready",exact=True).click()
    page.locator("#trace").get_by_text("Follow-up answer", exact=True).wait_for()
    assert page.evaluate("runs.find(r => r.result === 'Follow-up answer').conversation_id !== 'other-fixture'")
    assert page.evaluate("calls.every(c => !c.prompt.includes('Old answer'))")
    page.close()
    print(f"PASS {width}px: browse and return while a reply runs, preserve other view at completion")


if __name__ == "__main__":
    assets = Path(__file__).resolve().parents[1] / "web"
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=assets)) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=os.getenv("HALO_TEST_CHROMIUM"))
            for width in (320, 390, 768, 1440):
                verify(browser, f"http://127.0.0.1:{server.server_port}", width)
            for width in (390, 1440):
                verify_background(browser, f"http://127.0.0.1:{server.server_port}", width)
            browser.close()
        server.shutdown()
