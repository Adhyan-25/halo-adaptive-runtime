import assert from "node:assert/strict";
import test from "node:test";
import { runAgentStage } from "./agent.mjs";

const modelId = "qwen3:4b";
const digest = "a".repeat(64);
const changedDigest = "b".repeat(64);
const calc = (operation, a, b) => ({
  type: "function",
  function: { name: "calculate", arguments: { operation, a, b } },
});

function daemon({ replies = [], capabilities = ["completion", "tools"], digestFor = () => digest,
  onChat } = {}) {
  const requests = [];
  const chats = [];
  const fetcher = async (url, options = {}) => {
    assert.equal(options.redirect, "error");
    const path = new URL(url).pathname;
    if (path === "/api/tags") {
      return Response.json({ models: [{ name: modelId, size: 2_500_000_000, digest: digestFor(chats.length) }] });
    }
    if (path === "/api/show") return Response.json({ model_info: {}, capabilities });
    assert.equal(path, "/api/chat");
    const body = JSON.parse(options.body);
    requests.push(body);
    chats.push(body);
    if (onChat) return onChat({ body, options, index: chats.length - 1 });
    const reply = replies.shift();
    assert.ok(reply, "unexpected extra model call");
    return Response.json({ model: modelId, done: true, prompt_eval_count: 11, eval_count: 5,
      message: { role: "assistant", content: reply.content ?? "", ...(reply.tool_calls ? { tool_calls: reply.tool_calls } : {}) },
      ...(reply.done_reason ? { done_reason: reply.done_reason } : {}),
    });
  };
  return { fetcher, requests, chats };
}

const run = (fixture, options = {}) => runAgentStage({ modelId, prompt: "Compute the requested value.",
  maxTokens: 120, expectedDigest: digest, fetcher: fixture.fetcher, ...options });

const toolCall = (name, args) => ({ type: "function", function: { name, arguments: args } });

test("real Pi executes the native calculate tool and receives its computed result", async () => {
  const f = daemon({ replies: [
    { tool_calls: [calc("multiply", 6, 7)] },
    { content: "The product is 42." },
  ] });
  const result = await run(f);

  assert.equal(result.text, "The product is 42.");
  assert.equal(result.agent.modelCalls, 2);
  assert.equal(result.agent.toolCalls, 1);
  assert.equal(result.input_tokens, 22);
  assert.equal(result.output_tokens, 10);
  assert.equal(f.chats.length, result.agent.modelCalls);
  assert.equal(f.requests[0].options.num_predict, 120);
  assert.deepEqual(f.requests[0].tools.map(tool => tool.function.name), ["calculate"]);
  const schema = f.requests[0].tools[0].function.parameters;
  assert.deepEqual(schema.properties.operation.enum, ["add", "subtract", "multiply", "divide"]);
  assert.equal(schema.properties.a.type, "number");
  assert.equal(schema.properties.b.type, "number");
  assert.deepEqual(schema.required, ["operation", "a", "b"]);
  const toolResult = f.requests[1].messages.find(message => message.role === "tool");
  assert.ok(toolResult, "the follow-up request includes a tool result");
  assert.match(toolResult.content, /42/);
});

test("plain text that claims calculation does not count as a tool call", async () => {
  const claim = "I used calculate and the answer is 999.";
  const f = daemon({ replies: [{ content: claim }] });
  const result = await run(f);

  assert.equal(result.text, claim);
  assert.equal(result.agent.modelCalls, 1);
  assert.equal(result.agent.toolCalls, 0);
  assert.equal(f.chats.length, result.agent.modelCalls);
  assert.equal(f.requests[0].messages.some(message => message.role === "tool"), false);
});

test("the stage permits at most six model calls and five tool calls", async () => {
  const f = daemon({ replies: [
    { tool_calls: [calc("add", 1, 2)] },
    { tool_calls: [calc("multiply", 3, 4)] },
    { tool_calls: [calc("add", 12, 1)] },
    { tool_calls: [calc("add", 13, 1)] },
    { tool_calls: [calc("add", 14, 1)] },
    { content: "The result is 15." },
  ] });
  const result = await run(f);

  assert.equal(result.text, "The result is 15.");
  assert.equal(result.agent.modelCalls, 6);
  assert.equal(result.agent.toolCalls, 5);
  assert.equal(f.chats.length, result.agent.modelCalls);
  assert.equal(f.requests[0].tools.length, 1);
  assert.equal(f.requests[0].tools[0].function.name, "calculate");
  for (const body of f.requests.slice(1)) {
    assert.ok(body.messages.some(message => message.role === "tool"), "each later turn receives prior tool output");
  }
  assert.equal(result.input_tokens, 66);
  assert.equal(result.output_tokens, 30);

  const overLimit = daemon({ replies: [
    { tool_calls: [calc("add", 1, 2)] },
    { tool_calls: [calc("multiply", 3, 4)] },
    { tool_calls: [calc("subtract", 12, 5)] },
    { tool_calls: [calc("add", 1, 1)] },
    { tool_calls: [calc("add", 1, 1)] },
    { tool_calls: [calc("add", 1, 1)] },
  ] });
  await assert.rejects(run(overLimit), /tool-call limit/i);
  assert.equal(overLimit.chats.length, 6, "there is no seventh model call");
  assert.equal(overLimit.requests[5].messages.filter(message => message.role === "tool").length, 5,
    "only the first five tool calls execute");
});

test("Pi sends canonical raw PNG, JPEG, and WebP base64 only to a vision-capable local model", async () => {
  const samples = [
    ["PNG", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
    ["JPEG", Buffer.from([0xff, 0xd8, 0xff, 0xd9])],
    ["WebP", Buffer.from("RIFF", "ascii"), Buffer.from([4, 0, 0, 0]), Buffer.from("WEBP", "ascii")],
  ].map(([type, ...parts]) => [type, Buffer.concat(parts).toString("base64")]);
  for (const [type, image] of samples) {
    const f = daemon({ capabilities: ["completion", "tools", "vision"], replies: [{ content: `Saw ${type}.` }] });
    const result = await run(f, { image });
    assert.equal(result.text, `Saw ${type}.`);
    const user = f.requests[0].messages.find(message => message.role === "user");
    assert.deepEqual(user.images, [image]);
    assert.equal(user.content, "Compute the requested value.");
    assert.equal(user.images[0].startsWith("data:"), false, "Ollama receives raw base64, not a data URL");
  }

  const noVision = daemon({ capabilities: ["completion", "tools"] });
  await assert.rejects(run(noVision, { image: samples[0][1] }), /vision/i);
  assert.equal(noVision.chats.length, 0);
});

test("image input is validated and capped at two MiB before Pi calls the model", async () => {
  const valid = Buffer.from([0xff, 0xd8, 0xff, 0xd9, ...Buffer.alloc(2 * 1024 * 1024 - 4)]).toString("base64");
  const f = daemon({ capabilities: ["tools", "vision"], replies: [{ content: "ok" }] });
  assert.equal((await run(f, { image: valid })).text, "ok");

  const tooLarge = Buffer.from([0xff, 0xd8, 0xff, 0xd9, ...Buffer.alloc(2 * 1024 * 1024 - 3)]).toString("base64");
  const rejected = daemon({ capabilities: ["tools", "vision"] });
  await assert.rejects(run(rejected, { image: tooLarge }), /image|2 MiB|size/i);
  assert.equal(rejected.chats.length, 0);
  await assert.rejects(run(daemon(), { image: "not-base64" }), /image|base64|invalid/i);
});

test("document tools read UTF-8 text by offset and search it alongside calculator", async () => {
  const document = "Résumé: seven times six is 42.\nThe local source remains available for search.";
  const f = daemon({ replies: [
    { tool_calls: [toolCall("read_document", { offset: 0 })] },
    { tool_calls: [toolCall("search_document", { query: "seven times six" })] },
    { tool_calls: [calc("multiply", 7, 6)] },
    { content: "The document says seven times six is 42." },
  ] });
  const result = await run(f, { document });

  assert.equal(result.text, "The document says seven times six is 42.");
  assert.equal(result.agent.modelCalls, 4);
  assert.equal(result.agent.toolCalls, 3);
  assert.deepEqual(f.requests[0].tools.map(tool => tool.function.name), ["calculate", "read_document", "search_document"]);
  const readSchema = f.requests[0].tools.find(tool => tool.function.name === "read_document").function.parameters;
  assert.equal(readSchema.properties.offset.type, "integer");
  assert.deepEqual(readSchema.required, ["offset"]);
  const searchSchema = f.requests[0].tools.find(tool => tool.function.name === "search_document").function.parameters;
  assert.equal(searchSchema.properties.query.type, "string");
  assert.deepEqual(searchSchema.required, ["query"]);
  const toolResults = f.requests[1].messages.filter(message => message.role === "tool");
  assert.ok(toolResults.some(message => message.content.includes("Résumé")));
  assert.ok(f.requests[2].messages.some(message => message.role === "tool" && message.content.includes("seven times six")));
  assert.ok(f.requests[3].messages.some(message => message.role === "tool" && message.content.includes("42")));
});

test("document input accepts at most 12,000 UTF-8 bytes", async () => {
  const within = "é".repeat(6000);
  const f = daemon({ replies: [{ content: "readable" }] });
  assert.equal((await run(f, { document: within })).text, "readable");
  const tooLarge = daemon();
  await assert.rejects(run(tooLarge, { document: within + "é" }), /document|12,?000|size/i);
  assert.equal(tooLarge.chats.length, 0);
});

test("tool capability and model digest are checked before using the local model", async () => {
  const unsupported = daemon({ capabilities: ["completion"] });
  await assert.rejects(run(unsupported), /tool/i);
  assert.equal(unsupported.chats.length, 0);

  const drifted = daemon({ replies: [{ tool_calls: [calc("add", 2, 3)] }],
    digestFor: count => count === 0 ? digest : changedDigest });
  await assert.rejects(run(drifted), /digest|changed|verified|local/i);
  assert.equal(drifted.chats.length, 1);
});

test("invalid calculator arguments fail before Pi can make another model call", async () => {
  const f = daemon({ replies: [{ tool_calls: [calc("divide", 5, 0)] }, { content: "not reached" }] });
  await assert.rejects(run(f), /unsafe|invalid|zero|tool/i);
  assert.equal(f.chats.length, 1);
});

test("cancellation interrupts an in-flight Ollama request", async () => {
  const controller = new AbortController();
  const f = daemon({ onChat: ({ options }) => new Promise((resolve, reject) => {
    const abort = () => reject(options.signal.reason ?? new DOMException("Aborted", "AbortError"));
    if (options.signal.aborted) return abort();
    options.signal.addEventListener("abort", abort, { once: true });
    setTimeout(() => resolve(Response.json({ model: modelId, done: true, prompt_eval_count: 1, eval_count: 1,
      message: { role: "assistant", content: "late reply" } })), 100);
  }) });
  const result = run(f, { signal: controller.signal });
  setTimeout(() => controller.abort(), 0);

  await assert.rejects(result);
  assert.equal(f.chats.length, 1);
});

test("Ollama output cutoff is surfaced explicitly", async () => {
  const f = daemon({ replies: [{ content: "An unfinished answer", done_reason: "length",
    tool_calls: [calc("add", 20, 22)] }] });
  const result = await run(f);

  assert.equal(result.text, "An unfinished answer");
  assert.equal(result.stop_reason, "output-limit");
  assert.equal(result.agent.modelCalls, 1);
  assert.equal(result.agent.toolCalls, 0);
  assert.equal(f.chats.length, result.agent.modelCalls);
});
