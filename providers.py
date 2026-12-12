"""Small stdlib-only adapters for local and hosted chat models."""

from __future__ import annotations

import http.client
import math
from email.utils import parsedate_to_datetime
import base64
import binascii
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable


OLLAMA_URL = "http://localhost:11434/api/chat"
OPENAI_URL = "https://api.openai.com/v1/chat/completions"
OLLAMA_TAGS_URL = "http://127.0.0.1:11434/api/tags"
RELAY_ENV_KEYS = {
    "anthropic": "ANTHROPIC_API_KEY",
    "openai": "OPENAI_API_KEY",
    "gemini": "GEMINI_API_KEY",
    "groq": "GROQ_API_KEY",
    "openrouter": "OPENROUTER_API_KEY",
}
RELAY_LABELS = {
    "ollama": "Ollama",
    "anthropic": "Anthropic Claude",
    "openai": "OpenAI",
    "gemini": "Google Gemini",
    "groq": "Groq",
    "openrouter": "OpenRouter",
}
OPENAI_COMPAT_URLS = {
    "openai": OPENAI_URL,
    "groq": "https://api.groq.com/openai/v1/chat/completions",
    "openrouter": "https://openrouter.ai/api/v1/chat/completions",
}
_discovered_local_model = ""
_installed_local_models: list[str] = []
_installed_local_versions: dict[str, str] = {}


class ProviderError(RuntimeError):
    """A concise, safe-to-display provider failure."""

    def __init__(self, message: str, *, model: str | None = None) -> None:
        super().__init__(message)
        self.model = model
        self.input_tokens: int | None = None
        self.output_tokens: int | None = None
        self.code: str | None = None


def settings() -> dict[str, Any]:
    """Return effective model names and whether each provider is configured."""
    local_model = os.environ.get("OLLAMA_MODEL", "").strip() or _discovered_local_model
    cloud_model = os.environ.get("OPENAI_MODEL", "").strip()
    api_key = os.environ.get("OPENAI_API_KEY", "").strip()
    return {
        "local_model": local_model,
        "local_models": list(_installed_local_models),
        "local_model_versions": dict(_installed_local_versions),
        "cloud_model": cloud_model,
        "local_configured": bool(local_model),
        "cloud_configured": bool(cloud_model and api_key),
        "server_providers": server_providers(),
    }


def server_providers() -> dict[str, bool]:
    """Return which cloud providers have an API key set in the server environment."""
    return {
        provider: bool(os.environ.get(env_name, "").strip())
        for provider, env_name in RELAY_ENV_KEYS.items()
    }


def _ollama_tags() -> dict[str, str | None]:
    """Return exact model names and only complete, unambiguous Ollama digests."""
    try:
        request = urllib.request.Request(OLLAMA_TAGS_URL, method="GET")
        with urllib.request.urlopen(request, timeout=1) as response:
            payload = json.loads(response.read().decode("utf-8"))
        models = payload.get("models") if isinstance(payload, dict) else None
        if not isinstance(models, list):
            return {}
        entries: dict[str, str | None] = {}
        for item in models:
            if not isinstance(item, dict):
                continue
            name = item.get("name") or item.get("model")
            if not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9._:/-]{1,120}", name):
                continue
            digest = item.get("digest")
            match = re.fullmatch(r"(?:sha256:)?([a-fA-F0-9]{64})", digest) if isinstance(digest, str) else None
            version = "sha256:" + match.group(1).lower() if match else None
            if item.get("model") and item["model"] != name or (name in entries and entries[name] != version):
                version = None
            entries[name] = version
        return entries
    except (urllib.error.URLError, TimeoutError, OSError, UnicodeDecodeError, json.JSONDecodeError):
        return {}


def discover_local_model() -> str:
    """Choose the first installed Ollama model when no model was specified."""
    global _discovered_local_model, _installed_local_models, _installed_local_versions
    tags = dict(list(_ollama_tags().items())[:40])
    _installed_local_models = list(tags)
    _installed_local_versions = {name: digest for name, digest in tags.items() if digest}
    previous = _discovered_local_model if _discovered_local_model in tags else ""
    _discovered_local_model = os.environ.get("OLLAMA_MODEL", "").strip() or previous or next(iter(tags), "")
    return _discovered_local_model


def _messages(prompt: str) -> list[dict[str, str]]:
    """Pass the router's task-stage prompt to the selected model."""
    return [{"role": "user", "content": prompt}]


def _strip_json_fence(text: str) -> str:
    stripped = text.strip()
    match = re.match(r"^```(?:json)?\s*([\s\S]*?)\s*```$", stripped, re.IGNORECASE)
    return match.group(1).strip() if match else stripped


def _http_error_detail(provider: str, exc: urllib.error.HTTPError) -> tuple[str, str | None]:
    label = RELAY_LABELS.get(provider, provider)
    detail = ""
    code = None
    try:
        raw = exc.read(65_537)
        parsed = json.loads(raw) if len(raw) <= 65_536 else None
        if isinstance(parsed, dict):
            err = parsed.get("error")
            if (provider in ("openai", "groq") and exc.code == 400 and isinstance(err, dict)
                    and err.get("code") == "context_length_exceeded"):
                code = "MODEL_CONTEXT_LIMIT"
            detail = (err.get("message") if isinstance(err, dict) else None) or parsed.get("message") or ""
    except (OSError, ValueError, TypeError):
        pass
    clean = str(detail).strip()[:180]
    suffix = f" {clean}" if clean else ""
    if exc.code in (401, 403):
        return f"{label} rejected the API key (HTTP {exc.code}).{suffix}", None
    if exc.code == 429:
        return f"{label} rate-limited this request (HTTP 429).{suffix}", (
            "MODEL_QUOTA_LIMIT" if provider in ("openai", "groq", "gemini", "anthropic") else None
        )
    return f"{label} request failed (HTTP {exc.code}).{suffix}", code


def _local_ollama_with_progress(body: dict[str, Any], model: str, timeout: int,
                                progress: Callable[[str], None]) -> dict[str, Any]:
    # Fixed, local upstream only. No redirects, proxy, credentials or event payloads.
    target = urllib.parse.urlsplit(OLLAMA_URL)
    if target.scheme != "http" or target.hostname not in ("localhost", "127.0.0.1"):
        raise ValueError("Ollama progress is available only with a local model server.")
    conn = http.client.HTTPConnection(target.hostname, target.port or 11434, timeout=timeout)
    phase = "connecting"
    def report(value: str):
        nonlocal phase
        phase = value
        progress(value)
    try:
        report("connecting")
        conn.connect()
        report("connected")
        report("sending")
        conn.request("POST", target.path, json.dumps(body).encode(), {"Content-Type": "application/json"})
        report("waiting")
        response = conn.getresponse()
        if not 200 <= response.status < 300:
            err = ProviderError(f"Ollama rejected the request (HTTP {response.status}).", model=model)
            err.http_status = response.status if 400 <= response.status < 600 else 502
            raise err
        report("receiving")
        raw = response.read(2_000_001)
        if len(raw) > 2_000_000:
            raise ValueError("Ollama response exceeded the size limit.")
        parsed = json.loads(raw)
        if not isinstance(parsed, dict) or not isinstance(parsed.get("message"), dict):
            raise ValueError("Ollama response was not a chat message.")
        return parsed
    except (OSError, http.client.HTTPException) as exc:
        message = {
            "connecting": "Could not connect to Ollama. Check that the local Ollama service is running.",
            "sending": "Connected to Ollama, but could not send the request.",
            "waiting": "Connected to Ollama and sent the request, but no response arrived.",
            "receiving": "The connection closed or timed out while reading Ollama’s response.",
        }.get(phase, "The local Ollama connection failed.")
        err = ProviderError(message, model=model)
        err.http_status = 504 if isinstance(exc, TimeoutError) else 502
        raise err from None
    except (ValueError, UnicodeError):
        err = ProviderError("Ollama returned an invalid response.", model=model)
        err.http_status = 502
        raise err from None
    finally:
        conn.close()


def _openrouter_throttle(exc: urllib.error.HTTPError) -> dict[str, Any]:
    source = None
    try:
        raw = exc.read(65_537)
        if len(raw) <= 65_536:
            source = json.loads(raw)["error"]["metadata"]["limit_source"]
    except (OSError, ValueError, KeyError, TypeError):
        pass
    scope = ("account" if source == "openrouter_free_tier_per_minute" else
             "upstream" if source == "upstream_provider_shared_pool" else "unknown")
    now = time.time()
    retry = exc.headers.get("Retry-After", "") if exc.headers else ""
    reset = exc.headers.get("X-RateLimit-Reset", "") if exc.headers else ""
    delays = []
    if re.fullmatch(r"[0-9]{1,6}", retry):
        delays.append(int(retry))
    elif re.match(r"^[A-Za-z]{3}, ", retry):
        try:
            delays.append(math.ceil(parsedate_to_datetime(retry).timestamp() - now))
        except (TypeError, ValueError, OSError, OverflowError):
            pass
    if scope == "account" and re.fullmatch(r"[0-9]{13}", reset):
        delays.append(math.ceil(int(reset) / 1000 - now))
    seconds = max((n for n in delays if 0 < n <= 604800), default=None)
    message = {
        "account": "Your OpenRouter free request limit was reached (HTTP 429). Other free OpenRouter models share this limit.",
        "upstream": "The provider serving this OpenRouter model is temporarily rate-limited (HTTP 429).",
        "unknown": "OpenRouter returned HTTP 429 without identifying which limit was reached.",
    }[scope]
    return {"code": "OPENROUTER_THROTTLED", "rate_limit_scope": scope, "retry_after_seconds": seconds,
            "error": message + (f" Wait at least {seconds} seconds before retrying." if seconds else " Try again later.")}


def _relay_request(provider: str, url: str, headers: dict[str, str], body: dict[str, Any],
                   model: str, timeout: int = 45) -> dict[str, Any]:
    request = urllib.request.Request(
        url,
        data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    try:
        image_request = provider == "gemini" and any(
            "inlineData" in part for part in body["contents"][0]["parts"])
        open_request = (urllib.request.build_opener(_NoRedirect()).open
                        if provider == "openrouter" or image_request else urllib.request.urlopen)
        with open_request(request, timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        if provider == "openrouter" and exc.code == 429:
            throttle = _openrouter_throttle(exc)
            err = ProviderError(throttle["error"], model=model)
            err.http_status = 429
            err.throttle = throttle
            raise err from None
        if provider == "openrouter" or image_request:
            message = f"{('OpenRouter' if provider == 'openrouter' else 'Gemini')} request failed (HTTP {exc.code})."
            code = None
        else:
            message, code = _http_error_detail(provider, exc)
        err = ProviderError(message, model=model)
        err.code = code
        err.http_status = exc.code if 400 <= exc.code < 600 else 502  # type: ignore[attr-defined]
        raise err from None
    except (urllib.error.URLError, TimeoutError, OSError):
        err = ProviderError(f"{RELAY_LABELS.get(provider, provider)} is unavailable or timed out.", model=model)
        err.http_status = 504  # type: ignore[attr-defined]
        raise err from None
    except (UnicodeDecodeError, json.JSONDecodeError):
        err = ProviderError(f"{RELAY_LABELS.get(provider, provider)} returned an invalid response.", model=model)
        err.http_status = 502  # type: ignore[attr-defined]
        raise err from None


OPENROUTER_API = "https://openrouter.ai/api/v1"
ZERO_COST_ERROR = "Strict Zero Cost could not verify a free text route. Try Auto Free, a listed verified free model, or a local model."
ZERO_PRICE_FIELDS = ("prompt", "completion", "request", "input_cache_read", "input_cache_write")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def _openrouter_metadata(path, key=None):
    headers = {"Accept": "application/json"}
    if key:
        headers["Authorization"] = f"Bearer {key}"
    request = urllib.request.Request(OPENROUTER_API + path, headers=headers)
    with urllib.request.build_opener(_NoRedirect()).open(request, timeout=6) as response:
        raw = response.read(4 * 1024 * 1024 + 1)
        if len(raw) > 4 * 1024 * 1024:
            raise ValueError("Metadata response too large.")
        return json.loads(raw)


def openrouter_key_status(api_key):
    if not isinstance(api_key, str) or not re.fullmatch(r"[!-~]{1,2048}", api_key):
        raise ValueError("Enter a valid OpenRouter API key.")
    try:
        data = _openrouter_metadata("/key", api_key)["data"]
        if not isinstance(data, dict) or not isinstance(data.get("is_free_tier"), bool):
            return {"state": "unavailable"}
        if data.get("is_management_key") or data.get("is_provisioning_key"):
            return {"state": "rejected"}
        return {"state": "validated"}
    except urllib.error.HTTPError as exc:
        return {"state": "rejected" if exc.code in (401, 403) else "unavailable"}
    except (OSError, ValueError, TypeError, KeyError):
        return {"state": "unavailable"}


def _openrouter_allowance_number(value, *, count=False):
    # Reject coercions, infinities, NaN and out-of-range values; zero is data.
    if type(value) not in (int, float) or not 0 <= value <= 2**53 - 1:
        return None
    if count:
        return int(value) if int(value) == value else None
    return value


def openrouter_key_allowance(api_key):
    """Read an explicitly supplied key's published limits, not credits or a quota estimate."""
    if not isinstance(api_key, str) or not re.fullmatch(r"[!-~]{1,2048}", api_key):
        raise ValueError("Enter a valid OpenRouter API key.")
    result = {"state": "unavailable", "limit": None, "limit_remaining": None,
              "limit_reset": None, "free_model_daily_requests": None}
    try:
        # OpenRouter Get current API key: https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key
        data = _openrouter_metadata("/key", api_key)["data"]
        if not isinstance(data, dict):
            return result
        if data.get("is_management_key") or data.get("is_provisioning_key"):
            return {**result, "state": "rejected"}
        reset = data.get("limit_reset")
        daily = data.get("free_model_daily_requests")
        return {
            "state": "available",
            "limit": _openrouter_allowance_number(data.get("limit")),
            "limit_remaining": _openrouter_allowance_number(data.get("limit_remaining")),
            "limit_reset": reset if reset in ("daily", "weekly", "monthly") else None,
            "free_model_daily_requests": (
                {name: _openrouter_allowance_number(daily.get(name), count=True) for name in ("limit", "remaining", "used")}
                if isinstance(daily, dict) else None
            ),
        }
    except urllib.error.HTTPError as exc:
        exc.close()
        return {**result, "state": "rejected"} if exc.code in (401, 403) else result
    except (OSError, ValueError, TypeError, KeyError, RecursionError):
        return result


def _verified_free_model(model):
    # Auto Free's provider contract restricts it to free routes.
    if model == "openrouter/free":
        return True
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]*/[a-zA-Z0-9][a-zA-Z0-9._-]*:free", model):
        return False
    try:
        rows = _openrouter_metadata("/models")["data"]
        matches = [row for row in rows if isinstance(row, dict) and row.get("id") == model]
        if len(matches) != 1:
            return False
        row = matches[0]
        architecture = row["architecture"]
        prices = row["pricing"]
        if not isinstance(prices, dict):
            return False
        def zero(value):
            return type(value) in (str, int, float) and bool(
                re.fullmatch(r"0+(?:\.0+)?(?:e[+-]?\d+)?", str(value), re.ASCII | re.I)
            )
        return (
            isinstance(architecture["input_modalities"], list) and "text" in architecture["input_modalities"]
            and isinstance(architecture["output_modalities"], list) and "text" in architecture["output_modalities"]
            and (("endpoints" not in row) or (isinstance(row["endpoints"], list)
                 and "/api/v1/chat/completions" in row["endpoints"]))
            and all(zero(prices.get(field)) for field in ZERO_PRICE_FIELDS)
            and prices.get("overrides", []) == []
            and all(zero(value) for field, value in prices.items() if field != "overrides")
        )
    except (OSError, ValueError, TypeError, KeyError):
        return False


def openrouter_free_route(provider, model):
    return provider == "openrouter" and (model == "openrouter/free"
                                         or (not model.startswith("~") and model.endswith(":free")))


# Groq Chat Completions: https://console.groq.com/docs/api-reference
GROQ_EFFORT_MODELS = ("openai/gpt-oss-20b", "openai/gpt-oss-120b")
GROQ_EFFORTS = ("low", "medium", "high")


def _object_schema(properties):
    return {"type": "object", "properties": properties, "required": list(properties),
            "additionalProperties": False}


_TEXT = {"type": "string"}
_ANSWER_SCHEMA = _object_schema({"answer": _TEXT, "handoff": _TEXT})
_ASSESS_SCHEMA = _object_schema({"passed": {"type": "boolean"}, "explanation": _TEXT,
                                 "issues": {"type": "array", "items": _TEXT, "maxItems": 8}})
_PLAN_SCHEMA = _object_schema({"steps": {"type": "array", "minItems": 1, "maxItems": 5,
    "items": _object_schema({
        "id": _TEXT, "title": _TEXT, "instruction": _TEXT,
        "depends_on": {"type": "array", "items": _TEXT},
        "criteria": {"type": "array", "items": _TEXT, "minItems": 1, "maxItems": 5},
        "effort": {"type": "string", "enum": ["low", "medium", "high"]},
    })}})
_OLLAMA_STAGE_CONTRACTS = {"solve": _ANSWER_SCHEMA, "synthesize": _ANSWER_SCHEMA,
                   "assess": _ASSESS_SCHEMA, "plan": _PLAN_SCHEMA}


IMAGE_MAX_BYTES = 2 * 1024 * 1024
GEMINI_IMAGE_MODELS = frozenset(("gemini-2.5-flash", "gemini-2.5-flash-lite"))


def _gemini_image_part(image: Any) -> dict[str, Any]:
    if not isinstance(image, dict) or set(image) != {"data", "mime_type"}:
        raise ValueError("Attach one valid PNG, JPEG or WebP image up to 2 MiB.")
    data, mime = image["data"], image["mime_type"]
    if not isinstance(data, str) or not data or len(data) > 4 * ((IMAGE_MAX_BYTES + 2) // 3):
        raise ValueError("Attach one valid PNG, JPEG or WebP image up to 2 MiB.")
    try:
        raw = base64.b64decode(data, validate=True)
    except (ValueError, binascii.Error):
        raise ValueError("Attach one valid PNG, JPEG or WebP image up to 2 MiB.") from None
    png = len(raw) >= 45 and raw.startswith(bytes.fromhex("89504e470d0a1a0a0000000d49484452")) and raw.endswith(bytes.fromhex("0000000049454e44ae426082"))
    jpeg = len(raw) >= 10 and raw.startswith(bytes.fromhex("ffd8ff")) and raw.endswith(bytes.fromhex("ffd9"))
    webp = (len(raw) >= 20 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP"
            and raw[12:16] in (b"VP8 ", b"VP8L", b"VP8X") and int.from_bytes(raw[4:8], "little") == len(raw) - 8)
    if (not raw or len(raw) > IMAGE_MAX_BYTES or base64.b64encode(raw).decode("ascii") != data
            or not (mime == "image/png" and png or mime == "image/jpeg" and jpeg or mime == "image/webp" and webp)):
        raise ValueError("Attach one valid PNG, JPEG or WebP image up to 2 MiB.")
    return {"inlineData": {"mimeType": mime, "data": data}}


def relay_stage(
    provider: str,
    model: str,
    prompt: str,
    max_output_tokens: int,
    stage: str = "solve",
    api_key: str | None = None,
    strict_zero_cost: bool = False,
    expected_local_digest: str | None = None,
    *, reasoning_effort: str | None = None, quick_greeting: bool = False,
    progress: Callable[[str], None] | None = None,
    local_context: int | None = None,
    image: Any = None,
) -> dict[str, Any]:
    """Execute one workbench stage against Ollama or a cloud provider."""
    provider = provider.strip()
    model = model.strip()
    plain_reply = stage == "reply"
    clean_text = str.strip if plain_reply else _strip_json_fence
    image_part = None
    if image is not None:
        if strict_zero_cost or provider != "gemini" or model not in GEMINI_IMAGE_MODELS or stage != "solve":
            raise ValueError("Images require one selected Gemini 2.5 Flash or Flash-Lite model. No fallback was used.")
        image_part = _gemini_image_part(image)
    alias = provider == "openrouter" and len(model) <= 120 and re.fullmatch(
        r"~[a-zA-Z0-9._-]+/[a-zA-Z0-9._:-]+", model
    )
    if not alias and not re.fullmatch(r"[a-zA-Z0-9._:/-]{1,120}", model):
        raise ValueError("Enter a valid model identifier.")
    if not prompt or len(prompt) > 50000:
        raise ValueError("Prompt must be between 1 and 50,000 characters.")
    limit = max(32, min(4096, int(max_output_tokens)))
    guarded = provider == "openrouter" and strict_zero_cost or openrouter_free_route(provider, model)
    if strict_zero_cost and provider not in ("openrouter", "ollama"):
        raise ValueError(ZERO_COST_ERROR)

    if reasoning_effort is not None and (
        provider != "groq" or model not in GROQ_EFFORT_MODELS or reasoning_effort not in GROQ_EFFORTS
    ):
        raise ValueError("Set reasoning effort only for Groq GPT-OSS 20B or 120B (low, medium, high).")
    if local_context is not None and (provider != "ollama" or type(local_context) is not int or not 1024 <= local_context <= 32768):
        raise ValueError("Local context must be between 1,024 and 32,768 tokens for Ollama.")
    if quick_greeting and (provider != "ollama" or stage != "solve"
                           or not re.fullmatch(r"(hi|hello|hey)[.!?]*", prompt, re.IGNORECASE)):
        raise ValueError("Quick greetings require a local Ollama solve request.")
    if expected_local_digest is not None and provider != "ollama":
        raise ValueError("Expected a verified local Ollama digest.")
    if provider == "ollama":
        resolved = model if model != "auto" else (settings()["local_model"] or discover_local_model())
        if not resolved:
            err = ProviderError("No local Ollama model is installed or configured.", model=None)
            err.http_status = 400  # type: ignore[attr-defined]
            raise err
        body: dict[str, Any] = {
            "model": resolved,
            "stream": False,
            "messages": _messages(prompt),
            "options": {"num_predict": limit, "temperature": 0},
        }
        if not plain_reply:
            body["format"] = "json"
        if os.environ.get("RELAY_OLLAMA_CPU") == "1":
            body["options"].update(num_gpu=0, num_ctx=4096)
        if local_context is not None:
            body["options"]["num_ctx"] = local_context
        timeout = 420 if os.environ.get("RELAY_OLLAMA_CPU") == "1" else 90
        controlled_thinking = (
            re.match(r"^qwen3(?:[.:-]|$)", resolved.lower())
            or re.fullmatch(r"deepseek-r1(?::[a-z0-9._-]+)?", resolved.lower())
        ) and (plain_reply or stage in _OLLAMA_STAGE_CONTRACTS)
        if quick_greeting:
            timeout = 30
            body["options"].update(num_predict=min(limit, 96), num_ctx=min(local_context or 2048, 2048))
            body["format"] = _ANSWER_SCHEMA
            body["messages"].insert(0, {
                "role": "system",
                "content": ('You are HALO. Respond warmly to the greeting in one short sentence that offers help. '
                            'Return JSON only. Example: {"answer":"Hi! What can I help you with?",'
                            '"handoff":"Greeted the user."}'),
            })
        elif controlled_thinking and not plain_reply:
            # Thinking can consume the output limit before a chat answer has been emitted.
            body["format"] = _OLLAMA_STAGE_CONTRACTS[stage]
            body["messages"].insert(0, {
                "role": "system",
                "content": "You are HALO, an AI assistant. Follow the current task and return the requested JSON fields only.",
            })
        if controlled_thinking:
            body["think"] = False
        before = _ollama_tags().get(resolved) if expected_local_digest else None
        started = time.monotonic()
        payload = (_local_ollama_with_progress(body, resolved, timeout, progress) if progress is not None
                   else _relay_request("ollama", OLLAMA_URL, {"Content-Type": "application/json"}, body, resolved, timeout))
        inference_ms = round((time.monotonic() - started) * 1000)
        text = payload.get("message", {}).get("content", "")
        result = {
            "text": clean_text(text if isinstance(text, str) else ""),
            "input_tokens": payload.get("prompt_eval_count"),
            "output_tokens": payload.get("eval_count"),
            "model": payload.get("model", resolved),
            "auth_source": "local",
        }
        if payload.get("done_reason") == "length":
            result["stop_reason"] = "output-limit"
        if before and before == expected_local_digest and payload.get("model") == resolved:
            if _ollama_tags().get(resolved) == before:
                result["model_version"] = before
                result["verified_inference_ms"] = inference_ms
        return result

    if provider not in RELAY_ENV_KEYS:
        raise ValueError("Choose a supported model provider.")
    if api_key is not None and not isinstance(api_key, str):
        raise ValueError("Enter a valid API key.")
    user_key = (api_key or "").strip()
    key = user_key or os.environ.get(RELAY_ENV_KEYS[provider], "").strip()
    if not key:
        err = ProviderError(f"Link your {RELAY_LABELS[provider]} API key to unlock {model}.", model=model)
        err.http_status = 401  # type: ignore[attr-defined]
        raise err
    if guarded and not _verified_free_model(model):
        raise ValueError(ZERO_COST_ERROR)

    system_prompt = ("Answer directly in text or Markdown." if plain_reply
                     else "Return only a single valid JSON object with no markdown fences or extra text.")
    if provider == "anthropic":
        payload = _relay_request(
            provider,
            "https://api.anthropic.com/v1/messages",
            {
                "Content-Type": "application/json",
                "x-api-key": key,
                "anthropic-version": "2023-06-01",
            },
            {
                "model": model,
                "max_tokens": limit,
                "temperature": 0,
                "system": system_prompt,
                "messages": [{"role": "user", "content": prompt}],
            },
            model,
        )
        parts = payload.get("content") or []
        text = "".join(p.get("text", "") for p in parts if isinstance(p, dict) and p.get("type") == "text")
        usage = payload.get("usage") or {}
        return {
            "text": clean_text(text),
            "input_tokens": usage.get("input_tokens"),
            "output_tokens": usage.get("output_tokens"),
            "model": payload.get("model", model),
            "auth_source": "byok" if user_key else "server",
            **({"stop_reason": "output-limit"} if payload.get("stop_reason") == "max_tokens" else {}),
        }

    if provider == "gemini":
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{urllib.parse.quote(model, safe='')}:generateContent"
        generation_config = {"maxOutputTokens": limit, "responseMimeType": "text/plain" if plain_reply else "application/json"}
        if model != "gemini-3.5-flash-lite":
            generation_config["temperature"] = 0
        payload = _relay_request(
            provider,
            url,
            {"Content-Type": "application/json", "x-goog-api-key": key},
            {
                "contents": [{"role": "user", "parts": [{"text": prompt}] + ([image_part] if image_part else [])}],
                "generationConfig": generation_config,
            },
            model,
        )
        candidates = payload.get("candidates") or []
        parts = candidates[0].get("content", {}).get("parts", []) if candidates else []
        text = "".join(p.get("text", "") for p in parts if isinstance(p, dict))
        usage = payload.get("usageMetadata") or {}
        candidates_tokens = usage.get("candidatesTokenCount")
        thinking_tokens = usage.get("thoughtsTokenCount", 0)
        return {
            "text": clean_text(text),
            "input_tokens": usage.get("promptTokenCount"),
            "output_tokens": candidates_tokens + thinking_tokens
            if type(candidates_tokens) is int and candidates_tokens >= 0
            and type(thinking_tokens) is int and thinking_tokens >= 0 else None,
            "model": payload.get("modelVersion", model),
            "auth_source": "byok" if user_key else "server",
            **({"stop_reason": "output-limit"} if candidates and candidates[0].get("finishReason") == "MAX_TOKENS" else {}),
        }

    headers = {"Content-Type": "application/json", "Authorization": f"Bearer {key}"}
    compat_body: dict[str, Any] = {
        "model": model,
        "messages": [{"role": "system", "content": system_prompt}, {"role": "user", "content": prompt}],
    }
    if provider == "openai":
        compat_body["max_completion_tokens"] = limit
        if not plain_reply:
            compat_body["response_format"] = {"type": "json_object"}
    elif provider == "groq":
        compat_body["max_tokens"] = limit
        compat_body["temperature"] = 0
        if not plain_reply:
            compat_body["response_format"] = {"type": "json_object"}
        if reasoning_effort is not None:
            compat_body["reasoning_effort"] = reasoning_effort
    else:
        headers["HTTP-Referer"] = "https://relay-adaptive-runtime.vercel.app"
        headers["X-Title"] = "Relay Adaptive Runtime"
        compat_body["max_tokens"] = limit
        compat_body["temperature"] = 0

    if (provider == "openrouter" and model == "openrouter/free") and not plain_reply:
        compat_body["response_format"] = {"type": "json_object"}
    if guarded:
        compat_body["provider"] = {
            "allow_fallbacks": False,
            "max_price": dict.fromkeys(("prompt", "completion", "request", "image", "audio"), 0),
        }
        compat_body["plugins"] = [
            {"id": name, "enabled": False} for name in ("web", "file-parser", "response-healing")
        ]
    try:
        payload = _relay_request(provider, OPENAI_COMPAT_URLS[provider], headers, compat_body, model)
    except ProviderError as exc:
        if guarded and not getattr(exc, "throttle", None):
            exc.args = (f"{exc} Free cloud could not complete this request. Try another verified free model or a local model.",)
        raise
    choices = payload.get("choices") or []
    content = choices[0].get("message", {}).get("content", "") if choices else ""
    usage = payload.get("usage") or {}
    return {
        "text": clean_text(content if isinstance(content, str) else ""),
        "input_tokens": usage.get("prompt_tokens"),
        "output_tokens": usage.get("completion_tokens"),
        "model": payload.get("model", model),
        "auth_source": "byok" if user_key else "server",
        **({"stop_reason": "output-limit"} if choices and choices[0].get("finish_reason") == "length" else {}),
    }
