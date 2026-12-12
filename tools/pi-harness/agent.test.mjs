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

test("the stage permits at most three model calls and two calculate calls", async () => {
  const f = daemon({ replies: [
    { tool_calls: [calc("add", 1, 2)] },
    { tool_calls: [calc("multiply", 3, 4)] },
    { content: "The result is 12." },
  ] });
  const result = await run(f);

  assert.equal(result.text, "The result is 12.");
  assert.equal(result.agent.modelCalls, 3);
  assert.equal(result.agent.toolCalls, 2);
  assert.equal(f.chats.length, result.agent.modelCalls);
  assert.equal(f.requests[0].tools.length, 1);
  assert.equal(f.requests[0].tools[0].function.name, "calculate");
  for (const body of f.requests.slice(1)) {
    assert.ok(body.messages.some(message => message.role === "tool"), "each later turn receives prior tool output");
  }
  assert.equal(result.input_tokens, 33);
  assert.equal(result.output_tokens, 15);

  const overLimit = daemon({ replies: [
    { tool_calls: [calc("add", 1, 2)] },
    { tool_calls: [calc("multiply", 3, 4)] },
    { tool_calls: [calc("subtract", 12, 5)] },
  ] });
  await assert.rejects(run(overLimit), /tool-call limit/i);
  assert.equal(overLimit.chats.length, 3, "there is no fourth model call");
  assert.equal(overLimit.requests[2].messages.filter(message => message.role === "tool").length, 2,
    "only the first two calculate calls execute");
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
