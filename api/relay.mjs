import { resolveCliCredential, resolveVaultCredential } from "./vault.mjs";

const PROVIDER_LABELS = {
  anthropic: "Anthropic Claude",
  openai: "OpenAI",
  gemini: "Google Gemini",
  groq: "Groq",
  openrouter: "OpenRouter",
};

// Groq Chat Completions: https://console.groq.com/docs/api-reference
const GROQ_EFFORT_MODELS = new Set(["openai/gpt-oss-20b", "openai/gpt-oss-120b"]);
const GROQ_EFFORTS = new Set(["low", "medium", "high"]);
const MAX_PROMPT_CHARS = 50000;
const IMAGE_BYTES = 2 * 1024 * 1024;
const IMAGE_JSON_BYTES = 3_050_000;
const GEMINI_IMAGE_MODELS = new Set(["gemini-2.5-flash", "gemini-2.5-flash-lite"]);
const IMAGE_FIELDS = new Set(["provider", "model", "prompt", "stage", "max_output_tokens",
  "strict_zero_cost", "image", "image_cloud_consent", "api_key", "use_saved_connection"]);

function geminiImagePart(image) {
  if (!image || typeof image !== "object" || Array.isArray(image) ||
      Object.keys(image).sort().join() !== "data,mime_type") return null;
  const {mime_type: mimeType, data} = image;
  if (typeof data !== "string" || !data || data.length > 4 * Math.ceil(IMAGE_BYTES / 3) ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
  const bytes = Buffer.from(data, "base64");
  if (!bytes.length || bytes.length > IMAGE_BYTES || bytes.toString("base64") !== data) return null;
  const png = bytes.length >= 45 && bytes.subarray(0, 16).toString("hex") === "89504e470d0a1a0a0000000d49484452" &&
    bytes.subarray(-12).toString("hex") === "0000000049454e44ae426082";
  const jpeg = bytes.length >= 10 && bytes.subarray(0, 3).toString("hex") === "ffd8ff" &&
    bytes.subarray(-2).toString("hex") === "ffd9";
  const webp = bytes.length >= 20 && bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP" && ["VP8 ", "VP8L", "VP8X"].includes(bytes.toString("ascii", 12, 16)) &&
    bytes.readUInt32LE(4) === bytes.length - 8;
  if (!(mimeType === "image/png" && png || mimeType === "image/jpeg" && jpeg || mimeType === "image/webp" && webp)) return null;
  return {inlineData: {mimeType, data}};
}

async function boundedRelayJson(request, limit) {
  const reader = request.body?.getReader();
  if (!reader) throw new SyntaxError("Missing body.");
  const chunks = [];
  let count = 0;
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      count += value.byteLength;
      if (count > limit) return undefined;
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks, count).toString("utf8"));
  } finally {
    await reader.cancel().catch(() => {});
  }
}
const REQUEST_TIMEOUT_MS = 45000;
const OPENROUTER_API = "https://openrouter.ai/api/v1";
const ZERO_COST_ERROR = "Strict Zero Cost could not verify a free text route. Try Auto Free, a listed verified free model, or a local model.";
const ZERO_PRICE_FIELDS = ["prompt", "completion", "request", "input_cache_read", "input_cache_write"];
const zero = value => (typeof value === "string" || typeof value === "number") &&
  /^0+(?:\.0+)?(?:e[+-]?\d+)?$/i.test(String(value));

async function openRouterMetadata(path, key) {
  const headers = { accept: "application/json" };
  if (key) headers.authorization = `Bearer ${key}`;
  return fetch(OPENROUTER_API + path, { headers, redirect: "error", signal: AbortSignal.timeout(6000) });
}

async function openRouterKeyStatus(key) {
  if (typeof key !== "string" || !/^[!-~]{1,2048}$/.test(key)) {
    return jsonResponse({ error: "Enter a valid OpenRouter API key." }, 400);
  }
  try {
    const response = await openRouterMetadata("/key", key);
    if ([401, 403].includes(response.status)) return jsonResponse({ state: "rejected" });
    if (response.ok) {
      const { data } = await response.json();
      if (typeof data?.is_free_tier === "boolean") {
        return jsonResponse({ state: data.is_management_key || data.is_provisioning_key ? "rejected" : "validated" });
      }
    }
  } catch {
    // Metadata availability does not establish whether the key is valid.
  }
  return jsonResponse({ state: "unavailable" });
}

// OpenRouter's current-key metadata reports key limits, not account credits.
const emptyOpenRouterAllowance = { state: "unavailable", limit: null, limit_remaining: null,
  limit_reset: null, free_model_daily_requests: null };
const allowanceNumber = value => typeof value === "number" && Number.isFinite(value) && value >= 0
  && value <= Number.MAX_SAFE_INTEGER ? value : null;
const allowanceCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

async function openRouterAllowance(request, body) {
  const origin = request.headers.get("origin");
  if ((origin && origin !== new URL(request.url).origin) || request.headers.get("sec-fetch-site") === "cross-site") {
    return jsonResponse({ error: "Open this check from HALO." }, 403);
  }
  if (Object.keys(body).some(field => !["action", "api_key"].includes(field)) ||
      typeof body.api_key !== "string" || !/^[!-~]{1,2048}$/.test(body.api_key)) {
    return jsonResponse({ error: "Supply an explicit OpenRouter key for this check." }, 400);
  }
  try {
    const response = await openRouterMetadata("/key", body.api_key);
    if ([401, 403].includes(response.status)) {
      return jsonResponse({ ...emptyOpenRouterAllowance, state: "rejected" });
    }
    if (!response.ok || !response.body) return jsonResponse(emptyOpenRouterAllowance);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let raw = "", bytes = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > 65_536) {
        await reader.cancel();
        return jsonResponse(emptyOpenRouterAllowance);
      }
      raw += decoder.decode(part.value, { stream: true });
    }
    const { data } = JSON.parse(raw + decoder.decode());
    if (!data || typeof data !== "object" || Array.isArray(data)) return jsonResponse(emptyOpenRouterAllowance);
    if (data.is_management_key || data.is_provisioning_key) {
      return jsonResponse({ ...emptyOpenRouterAllowance, state: "rejected" });
    }
    const daily = data.free_model_daily_requests;
    return jsonResponse({ state: "available", limit: allowanceNumber(data.limit),
      limit_remaining: allowanceNumber(data.limit_remaining),
      limit_reset: ["daily", "weekly", "monthly"].includes(data.limit_reset) ? data.limit_reset : null,
      free_model_daily_requests: daily && typeof daily === "object" && !Array.isArray(daily)
        ? { limit: allowanceCount(daily.limit), remaining: allowanceCount(daily.remaining), used: allowanceCount(daily.used) }
        : null });
  } catch {
    return jsonResponse(emptyOpenRouterAllowance);
  }
}

async function verifiedFreeModel(model) {
  if (model === "openrouter/free") return true;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*\/[a-zA-Z0-9][a-zA-Z0-9._-]*:free$/.test(model)) return false;
  try {
    const response = await openRouterMetadata("/models");
    if (!response.ok) return false;
    const raw = await response.text();
    if (raw.length > 4 * 1024 * 1024) return false;
    const matches = JSON.parse(raw).data.filter(row => row?.id === model);
    if (matches.length !== 1) return false;
    const { architecture, pricing, endpoints } = matches[0];
    const hasText = modalities => Array.isArray(modalities) && modalities.includes("text");
    return hasText(architecture?.input_modalities) && hasText(architecture?.output_modalities) &&
      (endpoints === undefined || (Array.isArray(endpoints) && endpoints.includes("/api/v1/chat/completions"))) &&
      ZERO_PRICE_FIELDS.every(field => zero(pricing?.[field])) &&
      (!Object.hasOwn(pricing, "overrides") || (Array.isArray(pricing.overrides) && !pricing.overrides.length)) &&
      Object.entries(pricing).every(([field, value]) => field === "overrides" || zero(value));
  } catch {
    return false;
  }
}

function jsonResponse(payload, status = 200) {
  return Response.json(payload, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function stripJsonFence(text) {
  if (typeof text !== "string") return "";
  const trimmed = text.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

function safeTokenCount(value) {
  return Number.isInteger(value) && value >= 0 ? value : null;
}

function parseProviderError(provider, status) {
  const label = PROVIDER_LABELS[provider];
  if (status === 401 || status === 403) return "Check your API key and model access (" + label + ", HTTP " + status + ").";
  if (status === 429) return label + " reached its rate limit or quota (HTTP 429).";
  if (status === 400 || status === 404) return label + " could not run this model (HTTP " + status + ").";
  return label + " request failed (HTTP " + status + ").";
}

function openRouterThrottle(raw, headers) {
  let source;
  try { if (raw.length <= 65_536) source = JSON.parse(raw)?.error?.metadata?.limit_source; } catch {}
  const scope = source === "openrouter_free_tier_per_minute" ? "account"
    : source === "upstream_provider_shared_pool" ? "upstream" : "unknown";
  const now = Date.now();
  const retry = headers.get("Retry-After") || "";
  const reset = headers.get("X-RateLimit-Reset") || "";
  const delays = [];
  if (/^[0-9]{1,6}$/.test(retry)) delays.push(Number(retry));
  else if (/^[A-Za-z]{3}, /.test(retry)) delays.push(Math.ceil((Date.parse(retry) - now) / 1000));
  if (scope === "account" && /^[0-9]{13}$/.test(reset)) delays.push(Math.ceil((Number(reset) - now) / 1000));
  const seconds = Math.max(0, ...delays.filter(n => Number.isInteger(n) && n > 0 && n <= 604800));
  const message = {
    account: "Your OpenRouter free request limit was reached (HTTP 429). Other free OpenRouter models share this limit.",
    upstream: "The provider serving this OpenRouter model is temporarily rate-limited (HTTP 429).",
    unknown: "OpenRouter returned HTTP 429 without identifying which limit was reached.",
  }[scope];
  return {
    code: "OPENROUTER_THROTTLED", rate_limit_scope: scope, retry_after_seconds: seconds || null,
    error: message + (seconds ? ` Wait at least ${seconds} seconds before retrying.` : " Try again later."),
  };
}

function geminiOutputTokens(usage) {
  const candidates = safeTokenCount(usage?.candidatesTokenCount);
  const thinking = Object.hasOwn(usage || {}, "thoughtsTokenCount") ? safeTokenCount(usage.thoughtsTokenCount) : 0;
  return candidates === null || thinking === null ? null : candidates + thinking;
}

function upstreamFailure(provider,status,raw) {
  const failure = new Error(parseProviderError(provider,status));
  failure.status = status;
  if (status === 429 && provider !== "openrouter") failure.code = "MODEL_QUOTA_LIMIT";
  if (status === 400 && ["openai","groq"].includes(provider) && raw.length <= 65_536) {
    try {
      if (JSON.parse(raw)?.error?.code === "context_length_exceeded") failure.code = "MODEL_CONTEXT_LIMIT";
    } catch { /* An unrecognized error cannot prove a context limit. */ }
  }
  return failure;
}

async function callUpstream({ provider, model, prompt, maxOutputTokens, apiKey, guarded, reasoningEffort, imagePart, plainReply }) {
  const systemPrompt = plainReply ? "Answer directly in text or Markdown."
    : "Return only a single valid JSON object with no markdown fences or extra text.";
  const cleanText = plainReply ? value => value.trim() : stripJsonFence;
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);

  if (provider === "anthropic") {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      redirect: "error",
      signal,
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model,
        max_tokens: maxOutputTokens,
        temperature: 0,
        system: systemPrompt,
        messages: [{ role: "user", content: prompt }],
      }),
    });
    const raw = await response.text();
    if (!response.ok) {
      throw upstreamFailure(provider,response.status,raw);
    }
    const data = JSON.parse(raw);
    const text = Array.isArray(data?.content)
      ? data.content.filter((part) => part?.type === "text").map((part) => part.text || "").join("")
      : "";
    return {
      text: cleanText(text),
      input_tokens: safeTokenCount(data?.usage?.input_tokens),
      output_tokens: safeTokenCount(data?.usage?.output_tokens),
      model: data?.model || model,
      ...(data?.stop_reason === "max_tokens" ? {stop_reason:"output-limit"} : {}),
    };
  }

  if (provider === "gemini") {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const response = await fetch(url, {
      method: "POST",
      signal,
      redirect: "error",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        contents: [{ role: "user", parts: imagePart ? [{text: prompt}, imagePart] : [{text: prompt}] }],
        generationConfig: {
          // Gemini 3.5 Flash-Lite deprecates sampling parameters.
          ...(model !== "gemini-3.5-flash-lite" && { temperature: 0 }),
          maxOutputTokens,
          responseMimeType: plainReply ? "text/plain" : "application/json",
        },
      }),
    });
    const raw = await response.text();
    if (!response.ok) {
      throw upstreamFailure(provider,response.status,raw);
    }
    const data = JSON.parse(raw);
    const parts = data?.candidates?.[0]?.content?.parts;
    const text = Array.isArray(parts) ? parts.map((part) => part?.text || "").join("") : "";
    return {
      text: cleanText(text),
      input_tokens: safeTokenCount(data?.usageMetadata?.promptTokenCount),
      output_tokens: geminiOutputTokens(data?.usageMetadata),
      model: data?.modelVersion || model,
      ...(data?.candidates?.[0]?.finishReason === "MAX_TOKENS" ? {stop_reason:"output-limit"} : {}),
    };
  }

  const endpoints = {
    openai: "https://api.openai.com/v1/chat/completions",
    groq: "https://api.groq.com/openai/v1/chat/completions",
    openrouter: "https://openrouter.ai/api/v1/chat/completions",
  };
  const headers = {
    "content-type": "application/json",
    authorization: `Bearer ${apiKey}`,
  };
  if (provider === "openrouter") {
    headers["HTTP-Referer"] = "https://relay-adaptive-runtime.vercel.app";
    headers["X-Title"] = "Relay Adaptive Runtime";
  }

  const body = {
    model,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: prompt },
    ],
  };
  if (provider === "openai") {
    body.max_completion_tokens = maxOutputTokens;
    if (!plainReply) body.response_format = { type: "json_object" };
  } else if (provider === "groq") {
    body.max_completion_tokens = maxOutputTokens;
    body.temperature = 0;
    if (reasoningEffort !== undefined || model.startsWith("openai/gpt-oss-")) {
      body.reasoning_effort = reasoningEffort ?? "low";
    }
    if (!plainReply) body.response_format = { type: "json_object" };
  } else {
    body.max_tokens = maxOutputTokens;
    body.temperature = 0;
    if (!plainReply && model === "openrouter/free") body.response_format = { type: "json_object" };
  }

  if (guarded) {
    body.provider = { allow_fallbacks: false, max_price: { prompt: 0, completion: 0, request: 0, image: 0, audio: 0 } };
    body.plugins = ["web", "file-parser", "response-healing"].map(id => ({ id, enabled: false }));
  }
  const response = await fetch(endpoints[provider], {
    method: "POST",
    redirect: "error",
    signal,
    headers,
    body: JSON.stringify(body),
  });
  const raw = await response.text();
  if (!response.ok) {
    if (provider === "openrouter" && response.status === 429) {
      throw Object.assign(new Error("OpenRouter throttled the request."), { status: 429,
        throttle: openRouterThrottle(raw, response.headers) });
    }
    throw upstreamFailure(provider,response.status,raw);
  }
  const data = JSON.parse(raw);
  const content = data?.choices?.[0]?.message?.content;
  const text = typeof content === "string" ? content : "";
  return {
    text: cleanText(text),
    input_tokens: safeTokenCount(data?.usage?.prompt_tokens),
    output_tokens: safeTokenCount(data?.usage?.completion_tokens),
    model: data?.model || model,
    ...(data?.choices?.[0]?.finish_reason === "length" ? {stop_reason:"output-limit"} : {}),
  };
}

export async function GET() {
  return jsonResponse({ runtime: "vercel", server_providers: {} });
}

export async function POST(request) {
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
    return jsonResponse({ error: "Send a JSON request body." }, 415);
  }
  const imageRequest = request.headers.get("x-halo-image") === "1";
  const limit = imageRequest ? IMAGE_JSON_BYTES : 210000;
  if (Number(request.headers.get("content-length")) > limit) {
    return jsonResponse({ error: "The request is too large." }, 413);
  }
  let body;
  try {
    body = await boundedRelayJson(request, limit);
    if (body === undefined) return jsonResponse({ error: "The request is too large." }, 413);
  } catch {
    return jsonResponse({ error: "Expected a valid JSON request body." }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse({ error: "Expected a JSON object." }, 400);
  }
  const deviceHeader = request.headers.get("authorization");
  const deviceToken = /^HaloDevice ([A-Za-z0-9_-]{43})$/.exec(deviceHeader || "")?.[1];
  if (deviceHeader && (/^HaloDevice\b/i.test(deviceHeader))) {
    const fields = new Set(["provider","model","prompt","stage","max_output_tokens","strict_zero_cost"]);
    if (!deviceToken || imageRequest || request.headers.has("cookie") || request.headers.has("origin") ||
        body.stage !== "reply" || Object.keys(body).some(field => !fields.has(field))) {
      return jsonResponse({error:"Use the CLI approval for one direct text request."},400);
    }
  }
  if (!imageRequest && ("image" in body || "image_cloud_consent" in body)) {
    return jsonResponse({error: "Use HALO’s image attachment send flow."}, 400);
  }
  if (imageRequest && request.headers.get("origin") !== new URL(request.url).origin) {
    return jsonResponse({error: "Send the image from HALO Workbench."}, 403);
  }
  if (imageRequest && Object.keys(body).some(field => !IMAGE_FIELDS.has(field))) {
    return jsonResponse({error: "An image request accepts one model and no add-ons or fallbacks."}, 400);
  }
  if (body.action === "validate_openrouter_key") return openRouterKeyStatus(body.api_key);
  if (body.action === "check_openrouter_allowance") return openRouterAllowance(request, body);
  const strict = Object.hasOwn(body, "strict_zero_cost") ? body.strict_zero_cost : false;
  if (typeof strict !== "boolean") return jsonResponse({ error: "Strict Zero Cost must be a boolean." }, 400);

  const provider = typeof body.provider === "string" ? body.provider.trim() : "";
  if (!Object.hasOwn(PROVIDER_LABELS, provider)) {
    return jsonResponse({ error: "Choose a supported cloud provider." }, 400);
  }
  if (strict && provider !== "openrouter") return jsonResponse({ error: ZERO_COST_ERROR }, 400);

  const model = typeof body.model === "string" ? body.model.trim() : "";
  const alias = provider === "openrouter" && model.length <= 120 &&
    /^~[a-zA-Z0-9._-]+\/[a-zA-Z0-9._:-]+$/.test(model);
  if (!alias && !/^[a-zA-Z0-9._:/-]{1,120}$/.test(model)) {
    return jsonResponse({ error: "Enter a valid model identifier." }, 400);
  }

  let imagePart;
  if (imageRequest) {
    if (strict || provider !== "gemini" || !GEMINI_IMAGE_MODELS.has(model) || body.stage !== "solve" ||
        body.image_cloud_consent !== true) {
      return jsonResponse({error: "Images require one selected Gemini 2.5 Flash or Flash-Lite model and consent to send to Google. No fallback was used."}, 400);
    }
    imagePart = geminiImagePart(body.image);
    if (!imagePart) return jsonResponse({error: "Attach one valid PNG, JPEG or WebP image up to 2 MiB."}, 400);
  }

  const reasoningEffort = body.reasoning_effort;
  if (Object.hasOwn(body, "reasoning_effort") &&
      (provider !== "groq" || !GROQ_EFFORT_MODELS.has(model) || !GROQ_EFFORTS.has(reasoningEffort))) {
    return jsonResponse({ error: "Reasoning effort is supported only for Groq GPT-OSS 20B or 120B (low, medium, high)." }, 400);
  }
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt || prompt.length > MAX_PROMPT_CHARS) {
    return jsonResponse({ error: "Prompt must be between 1 and 50,000 characters." }, 400);
  }

  const requestedTokens = Number(body.max_output_tokens);
  const maxOutputTokens = Number.isFinite(requestedTokens)
    ? Math.max(16, Math.min(4096, Math.trunc(requestedTokens)))
    : 1200;

  const userKey = typeof body.api_key === "string" ? body.api_key.trim() : "";
  const useSavedConnection = body.use_saved_connection === true;
  if (useSavedConnection && userKey) {
    return jsonResponse({ error: "Choose either a temporary key or your saved account connection." }, 400);
  }
  if (!userKey && !useSavedConnection && !deviceToken) {
    return jsonResponse(
      {
        error: `Link your ${PROVIDER_LABELS[provider]} API key to unlock ${model}.`,
        code: "KEY_REQUIRED",
      },
      401,
    );
  }

  if (userKey.length > 2048 || /[\r\n]/.test(userKey)) {
    return jsonResponse({ error: "Enter a valid API key." }, 400);
  }

  const guarded = provider === "openrouter" && (strict || model === "openrouter/free" || (!alias && model.endsWith(":free")));
  if (guarded) {
    const fields = new Set(["provider", "model", "prompt", "max_output_tokens", "stage", "api_key", "strict_zero_cost", "use_saved_connection"]);
    if (Object.keys(body).some(field => !fields.has(field))) {
      return jsonResponse({ error: "Strict Zero Cost accepts only a single text model and no add-ons or fallbacks." }, 400);
    }
  }
  if (guarded && !await verifiedFreeModel(model)) return jsonResponse({ error: ZERO_COST_ERROR }, 400);
  let resolvedKey = userKey;
  if (deviceToken) {
    try {
      resolvedKey = await resolveCliCredential(request,provider,model,deviceToken);
    } catch {
      return jsonResponse({error:"CLI saved connections are unavailable."},503);
    }
    if (!resolvedKey) return jsonResponse({error:"CLI approval expired, was used, or does not match this connection."},401);
  } else if (useSavedConnection) {
    const origin = request.headers.get("origin");
    if (!origin || origin !== new URL(request.url).origin) return jsonResponse({ error: "Open HALO from the account page." }, 403);
    try {
      resolvedKey = await resolveVaultCredential(request, provider);
    } catch (error) {
      if (error?.status === 401) return jsonResponse({ error: "Your HALO session expired. Sign in again to use this connection.", code: "AUTH_SESSION" }, 401);
      return jsonResponse({ error: error?.status === 503 ? error.message : "Saved provider connection is unavailable." }, error?.status || 503);
    }
    if (!resolvedKey) return jsonResponse({ error: `No saved ${PROVIDER_LABELS[provider]} connection was found.`, code: "KEY_REQUIRED" }, 401);
  }
  try {
    const result = await callUpstream({ provider, model, prompt, maxOutputTokens, apiKey: resolvedKey, guarded, reasoningEffort, imagePart, plainReply: body.stage === "reply" });
    return jsonResponse({
      ...result,
      auth_source: useSavedConnection || deviceToken ? "account" : "byok",
    });
  } catch (error) {
    const status = error?.name === "TimeoutError" ? 504 : Number.isInteger(error?.status) ? error.status : 502;
    const message = error?.name === "TimeoutError"
      ? `${PROVIDER_LABELS[provider]} timed out before returning a response.`
      : Number.isInteger(error?.status) ? error.message : "Upstream model request failed.";
    console.error(`[relay] provider=${provider} model=${model} status=${status}`);
    if (error?.throttle) return jsonResponse(error.throttle, 429);
    const hint = guarded ? " Free cloud could not complete this request. Try another verified free model or a local model." : "";
    return jsonResponse({ error: message + hint, ...(["MODEL_CONTEXT_LIMIT","MODEL_QUOTA_LIMIT"].includes(error?.code) ? {code:error.code} : {}) }, status >= 400 && status < 600 ? status : 502);
  }
}
