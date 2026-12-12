"""Actual Workbench: Smart routing and exact configured pins, with mocked relay only."""
from functools import partial
from http.server import ThreadingHTTPServer
import os
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright

from browser_workbench_chat import FIXTURE, QuietHandler


def check(browser, host, width):
    page = browser.new_page(viewport={"width": width, "height": 820}, has_touch=width < 600,
                            is_mobile=width < 600, reduced_motion="reduce")
    page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(host + "/") else route.abort())
    page.add_init_script("(" + FIXTURE + ")();" + """
      const relay = window.fetch;
      window.fetch = (url, options) => {
        if (url === '/api/relay' && options?.method === 'POST') {
          const request = JSON.parse(options.body);
          if (request.prompt.includes('Synthetic pin failure') || request.model === 'deepseek-r1:latest') {
            calls.push(request);
            return Promise.resolve(new Response(JSON.stringify({error:'Fixture unavailable'}),{status:503}));
          }
        }
        return relay(url, options);
      };
    """)
    page.goto(host + "/workbench.html")
    page.wait_for_function("typeof runtimeInfo !== 'undefined' && runtimeInfo.runtime === 'local'")
    page.evaluate("""() => {
      installLocalTaskModels(['fixture:latest']);
      providerKeyStore.set('gemini','fixture-key');
      providerKeyStore.set('openrouter','fixture-key');
      providerKeyStore.set('anthropic','connected-but-not-configured');
      routingPool['ollama:fixture:latest']={enabled:true};
      routingPool['gemini:gemini-2.5-pro']={enabled:true};
      renderSlotControls();syncForm();
    }""")

    def open_picker():
        page.locator("#primary-trigger").focus()
        page.keyboard.press("Enter")
        page.get_by_role("dialog", name="Choose how to answer").wait_for()

    def choose(model_id):
        page.locator(f'#model-results [data-model-id="{model_id}"]').press("Enter")
        assert page.locator("#model-picker").is_hidden()

    def send(message, expected_status="completed"):
        page.locator("#goal").fill(message)
        page.locator("#run-button").click()
        page.wait_for_function("(state) => !busy && selectedRun?.status === state", arg=expected_status)

    changes = page.locator(".conversation-model-change")
    open_picker()
    assert page.locator('#model-results [aria-pressed="true"]').get_attribute("data-model-id") == "smart-routing"
    label = page.locator('#model-results [data-model-id="ollama:fixture:latest"] .model-evidence').inner_text()
    assert "sha256:" not in label
    assert page.locator("#browse-models").evaluate("""button =>
        button.getBoundingClientRect().bottom <= button.closest("dialog").getBoundingClientRect().bottom""")
    assert "Ready for chat" in label and "Tools not tested" in label and "Vision not tested" in label
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    assert not page.locator('#model-results [data-model-id^="anthropic:"]').count()
    assert not page.locator('#model-results [data-model-id="openrouter:openrouter/free"]').count()
    page.screenshot(path=f"/tmp/halo-model-mode-{width}.png")
    page.get_by_role("button", name="Favorite fixture:latest", exact=True).press("Enter")
    page.get_by_role("button", name="Favorite Gemini 2.5 Pro", exact=True).press("Enter")
    choose("ollama:fixture:latest")
    assert page.locator("#primary-label").inner_text() == "fixture:latest"
    page.locator("#goal").fill("/agent Local only")
    page.locator("#run-button").click()
    assert page.evaluate("calls.length===0 && !busy")
    # A pinned model is a plain answer even if default advanced strategy is planned.
    page.evaluate("document.querySelector('#task-strategy').value='planned'")
    send("Private local fixture")
    assert page.evaluate("calls.length === 1 && calls[0].provider === 'ollama' && calls[0].stage === 'reply'")
    send("Who are you?")
    assert page.evaluate("""() => calls.length===2 && calls[1].provider==='ollama'
      && JSON.parse(calls[1].prompt.split(String.fromCharCode(10))[1]).prior_turns[0].user==='Private local fixture'""")

    assert changes.count() == 0
    page.keyboard.press("Control+Alt+p")
    assert page.evaluate("chatTurns[0]?.goal === 'Private local fixture' && chatTurns[1]?.goal === 'Who are you?'")
    assert "Gemini 2.5 Pro" in page.locator("#primary-label").inner_text()
    assert page.evaluate("selectedSlots.primary") == "ollama:fixture:latest"
    page.evaluate("runtimeInfo.pi_agent = true")
    page.locator("#goal").fill("/agent Cloud pin must stay blocked")
    page.locator("#run-button").click()
    assert page.evaluate("calls.length===2 && !busy")
    assert changes.count() == 0  # Selection alone is not a transcript event.
    send("Separate cloud question")
    cloud_notice = "Model changed from fixture:latest to Gemini 2.5 Pro."
    assert changes.all_inner_texts() == [cloud_notice]
    assert page.locator("#conversation-prompt").locator(".conversation-model-change + .conversation-user-message").inner_text().startswith("Separate cloud question")
    assert page.evaluate("""() => calls.length===3 && calls[2].provider==='gemini'
      && calls[2].stage==='reply' && !calls[2].prompt.includes('prior_turns')
      && !calls[2].prompt.includes('Private local fixture')""")
    send("Synthetic pin failure", "failed")
    assert changes.all_inner_texts() == [cloud_notice]
    assert page.evaluate("calls.length===4 && calls.at(-1).provider==='gemini'")

    page.evaluate("strictZeroCostControl.checked=true; strictZeroCostControl.dispatchEvent(new Event('change'));")
    open_picker()
    assert page.locator('#model-results [data-model-id="gemini:gemini-2.5-pro"]').is_disabled()
    page.keyboard.press("Escape")
    send("Blocked in zero-cost mode", "failed")
    assert page.evaluate("calls.length===4")
    page.evaluate("strictZeroCostControl.checked=false; document.querySelector('#task-strategy').value='auto';")

    open_picker()
    choose("smart-routing")
    assert page.locator("#primary-label").inner_text() == "Smart routing"
    send("A new smart routing question")
    smart_notice = "Switched from Gemini 2.5 Pro to Smart routing."
    assert changes.all_inner_texts() == [cloud_notice, smart_notice]
    assert page.evaluate("""() => calls.length===6 && calls[4].stage==='solve' &&
      calls[5].stage==='assess' && !calls[4].prompt.includes('prior_turns') &&
      !calls[4].prompt.includes('Separate cloud question')""")
    page.locator("#new-chat" if width < 760 else "#sidebar-new-chat").click()
    assert changes.count() == 0
    if width < 760:
        page.locator("#workbench-menu-open").click()
    page.locator("#chat-list").get_by_role("button", name="Private local fixture").click()
    assert changes.all_inner_texts() == [cloud_notice, smart_notice]
    page.locator("#new-chat" if width < 760 else "#sidebar-new-chat").click()
    page.evaluate("""() => {
      runtimeInfo.local_models=['deepseek-r1:latest','fixture:latest'];
      installLocalTaskModels(runtimeInfo.local_models);
      routingPool['ollama:deepseek-r1:latest']={enabled:true};
      selectedSlots.primary='ollama:deepseek-r1:latest';
      renderSlotControls();syncForm();
    }""")
    open_picker()
    assert "3 ready" in page.locator('#model-results [data-model-id="smart-routing"]').inner_text()
    choose("smart-routing")
    send("Hi")
    assert page.evaluate("""() => calls.slice(6).map(r => r.model).join() ===
      'deepseek-r1:latest,fixture:latest' && calls.slice(6).every(r => r.provider==='ollama')""")
    page.locator("#new-chat" if width < 760 else "#sidebar-new-chat").click()
    open_picker()
    choose("ollama:deepseek-r1:latest")
    send("Hi", "failed")
    assert page.evaluate("calls.length===9 && calls.at(-1).model==='deepseek-r1:latest'")
    page.close()
    print(f"PASS {width}: keyboard, configured pins, direct cloud/local, privacy and Smart routing restore")


def check_assignment_evidence(browser, host, cutoff=False):
    page = browser.new_page()
    page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(host + "/") else route.abort())
    page.add_init_script("(" + FIXTURE + ")(); const fixtureCutoff = " + str(cutoff).lower() + ";" + """
      const relay = window.fetch;
      const version = "sha256:" + "a".repeat(64);
      function json(data) { return Promise.resolve(new Response(JSON.stringify(data))); }
      window.fetch = (url, options) => {
        if (url === "/api/models") return json({local_model_versions:{"second:latest":version}});
        if (url === "/api/relay" && options?.method === "POST") {
          const request = JSON.parse(options.body);
          if (request.stage === "plan") {
            calls.push(request);
            return json({model:request.model,text:JSON.stringify({steps:[
              {id:"outline",title:"Outline",instruction:"Outline the response.",depends_on:[],criteria:["Clear outline"],effort:"low"},
              {id:"draft",title:"Draft",instruction:"Write the response.",depends_on:["outline"],criteria:["Uses the outline"],effort:"high"}
            ]})});
          }
          if (fixtureCutoff && request.stage === "solve" && request.model === "second:latest") {
            calls.push(request);
            return json({model:request.model,stop_reason:"output-limit",input_tokens:20,output_tokens:10,
              text:JSON.stringify({answer:"Incomplete fixture draft",handoff:"Do not send this draft"})});
          }
        }
        return relay(url, options);
      };
    """)
    page.goto(host + "/workbench.html")
    page.wait_for_function("typeof runtimeInfo !== 'undefined' && runtimeInfo.runtime === 'local'")
    page.evaluate("""() => {
      runtimeInfo.local_models=['first:latest','second:latest'];
      installLocalTaskModels(runtimeInfo.local_models);
      for (const model of runtimeInfo.local_models) routingPool['ollama:'+model]={enabled:true};
      document.querySelector('#task-strategy').value='planned';
      form.elements.policy.value='adaptive';
      routingPrefs.save({...routingPrefs.get(), learn:true});
      workbenchContractEvidence.set('ollama:second:latest',{
        kind:'workbench-contract',provider:'ollama',model:'second:latest',
        version:'sha256:'+'a'.repeat(64),state:'passed',at:Date.now()
      });
    }""")
    page.locator("#goal").fill("Plan a synthetic itinerary and draft it.")
    page.locator("#run-button").click()
    page.wait_for_function("!busy && selectedRun?.status === 'completed'")
    solves = page.evaluate("calls.filter(call=>call.stage==='solve').map(({model,prompt})=>({model,prompt}))")
    expected = ["first:latest", "second:latest"] + (["first:latest"] if cutoff else [])
    assert [call["model"] for call in solves] == expected, solves
    assert "Fixture handoff" in solves[1]["prompt"]
    if cutoff:
        assert "Fixture handoff" in solves[2]["prompt"]
        assert "Do not send this draft" not in solves[2]["prompt"]
        assert page.evaluate("selectedRun.steps.some(step => step.error_code === 'OUTPUT_LIMIT')")
    page.close()
    print("PASS planned Smart continues after cutoff" if cutoff else
          "PASS planned Smart uses exact recent answer evidence and passes the completed dependency")


if __name__ == "__main__":
    web = Path(__file__).resolve().parents[1] / "web"
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=web)) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=os.getenv("HALO_TEST_CHROMIUM"))
            for viewport in (320, 390, 1440):
                check(browser, f"http://127.0.0.1:{server.server_port}", viewport)
            check_assignment_evidence(browser, f"http://127.0.0.1:{server.server_port}")
            check_assignment_evidence(browser, f"http://127.0.0.1:{server.server_port}", cutoff=True)
            browser.close()
        server.shutdown()
