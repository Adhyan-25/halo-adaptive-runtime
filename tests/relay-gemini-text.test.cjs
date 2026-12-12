const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const current = "gemini-3.5-flash-lite";
const pinned = "gemini-2.5-flash";
const prompt = "Return a JSON greeting.";
const answer = '{"answer":"Hi!"}';
const apiKey = "fake-test-key";

test("hosted relay normalizes exact cutoff signals and leaves rejected usage unknown", async t => {
  const {POST} = await import("../api/relay.mjs");
  let upstream;
  t.mock.method(globalThis,"fetch",async () => upstream);
  const post = provider => POST(new Request("https://halo.example/api/relay",{
    method:"POST", headers:{"Content-Type":"application/json"},
    body:JSON.stringify({provider,model:"fixture",prompt,stage:"solve",api_key:apiKey}),
  }));
  for (const [provider,payload] of [
    ["gemini",{candidates:[{finishReason:"MAX_TOKENS"}],usageMetadata:{promptTokenCount:7,candidatesTokenCount:3,thoughtsTokenCount:6}}],
    ["anthropic",{stop_reason:"max_tokens",usage:{input_tokens:7,output_tokens:9}}],
    ["openai",{choices:[{finish_reason:"length"}],usage:{prompt_tokens:7,completion_tokens:9}}],
  ]) {
    upstream = Response.json(payload);
    const response = await post(provider);
    const result = await response.json();
    assert.equal(result.stop_reason,"output-limit",provider);
    assert.equal(result.input_tokens,7,provider);
    assert.equal(result.output_tokens,9,provider);
  }
  upstream = Response.json({error:{code:"context_length_exceeded",message:"untrusted upstream detail"}},{status:400});
  const context = await (await post("openai")).json();
  assert.equal(context.code,"MODEL_CONTEXT_LIMIT");
  assert.doesNotMatch(context.error,/untrusted/);
  upstream = Response.json({error:{message:"context_length_exceeded"}},{status:400});
  assert.equal((await (await post("openai")).json()).code,undefined);
  upstream = Response.json({}, {status:429});
  const quota = await (await post("gemini")).json();
  assert.equal(quota.code,"MODEL_QUOTA_LIMIT");
  assert.equal(quota.input_tokens,undefined);
  assert.equal(quota.output_tokens,undefined);
});

test("Gemini text uses the exact selected model and the corresponding request contract", async t => {
  const {POST} = await import("../api/relay.mjs");
  const fetch = t.mock.method(globalThis, "fetch", async (url, request) => {
    const isCurrent = url.includes(current);
    assert.equal(url, `https://generativelanguage.googleapis.com/v1beta/models/${isCurrent ? current : pinned}:generateContent`);
    assert.equal(request.headers["x-goog-api-key"], apiKey);
    assert.deepEqual(JSON.parse(request.body), {
      contents: [{role:"user",parts:[{text:prompt}]}],
      generationConfig: {maxOutputTokens:128, responseMimeType:"application/json", ...(!isCurrent ? {temperature:0} : {})},
    });
    return Response.json({candidates:[{content:{parts:[{text:answer}]}}]});
  });
  const post = (model, strict_zero_cost) => POST(new Request("https://halo.example/api/relay", {
    method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({
      provider:"gemini", model, stage:"solve", max_output_tokens:128, prompt, api_key:apiKey, strict_zero_cost,
    }),
  }));
  assert.equal((await post(current, true)).status, 400);
  assert.equal(fetch.mock.callCount(), 0);
  for (const id of [current, pinned]) {
    const response = await post(id, false);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.text, answer);
    assert.equal(result.model, id);
  }
  assert.equal(fetch.mock.callCount(), 2);
});

test("Gemini setup and model list recommend the current exact model but keep existing Windows selection", () => {
  const source = fs.readFileSync(path.join(__dirname, "../web/app.js"), "utf8");
  const start = source.indexOf("const PROVIDERS =");
  const end = source.indexOf("const HISTORY_STORAGE_KEY", start);
  const {PROVIDERS, MODELS} = vm.runInNewContext(source.slice(start,end) + "\n({PROVIDERS,MODELS});");
  assert.equal(PROVIDERS.gemini.defaultModel, current);
  assert.equal(PROVIDERS.gemini.desktopRestoreModel, pinned);
  for (const id of [current, pinned, "gemini-2.5-flash-lite"]) {
    assert.equal(MODELS.find(entry => entry.id === "gemini:" + id)?.model, id);
  }
  const currentEntry = MODELS.find(entry => entry.model === current);
  assert.equal(currentEntry.label, "Gemini 3.5 Flash-Lite");
  assert.equal(currentEntry.exactModel, true);
  assert.match(currentEntry.tag, /recommended/i);
  assert.match(MODELS.find(entry => entry.model === pinned).tag, /retired/i);
});

test("hosted pinned text preserves markdown and free-route constraints without forcing JSON", async t => {
  const {POST} = await import("../api/relay.mjs");
  const markdown = "```json\n{\"requested\":true}\n```";
  const directProviders = [
    ["openai","gpt-4.1-mini"], ["groq","openai/gpt-oss-20b"],
    ["openrouter","openrouter/free"], ["anthropic","claude-fixture"], ["gemini",current],
  ];
  const captured=[];
  const mock=t.mock.method(globalThis,"fetch",async (url, request)=>{
    const body = JSON.parse(request.body);
    captured.push([url,body]);
    assert.equal(body.response_format,undefined);
    if (url.includes("generativelanguage")) {
      assert.equal(body.generationConfig.responseMimeType,"text/plain");
      return Response.json({candidates:[{content:{parts:[{text:markdown}]}}]});
    }
    if (url.includes("anthropic")) {
      assert.match(body.system,/text or Markdown/);
      return Response.json({content:[{type:"text",text:markdown}]});
    }
    assert.match(body.messages[0].content,/text or Markdown/);
    if (url.includes("openrouter")) {
      assert.equal(body.provider.allow_fallbacks,false);
      assert.equal(body.provider.max_price.completion,0);
      assert.ok(body.plugins.every(plugin=>!plugin.enabled));
    }
    return Response.json({choices:[{message:{content:markdown}}]});
  });
  for (const [provider,model] of directProviders) {
    const res=await POST(new Request("https://halo.example/api/relay", {
      method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({
        provider, model, api_key:apiKey, prompt:"Please show a JSON example.", max_output_tokens:128,
        stage:"reply", strict_zero_cost:provider==="openrouter"
      })
    }));
    assert.equal(res.status,200,provider);
    assert.equal((await res.json()).text,markdown,provider);
  }
  assert.equal(mock.mock.callCount(),directProviders.length);
});
