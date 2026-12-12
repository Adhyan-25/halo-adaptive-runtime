"""Local bridge for isolated Pi document edits and calculator stages."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys


ROOT = Path(__file__).resolve().parent / "tools" / "pi-harness"
SCRIPT = ROOT / "edit-document.mjs"
FIELDS = {"provider", "model", "name", "text", "request", "consent",
          "strict_zero_cost", "local_only", "api_key"}


class EditError(ValueError):
    """Ready-to-display error without document or credential data."""


def _node_executable():
    if getattr(sys, "frozen", False):
        bundled = ROOT / "node.exe"
        # A standard package never accepts an external executable or installed Pi.
        return str(bundled) if bundled.is_file() else None
    return shutil.which("node")


def available():
    flag = os.environ.get("HALO_PI_DOCUMENT_PREVIEW")
    enabled = flag != "0" if getattr(sys, "frozen", False) else flag == "1"
    return (enabled and bool(_node_executable()) and SCRIPT.is_file()
            and (ROOT / "node_modules" / "@earendil-works" / "pi-agent-core").is_dir())


def cloud_editing_enabled():
    # Metered Gemini edits remain development-only until verified with the real API.
    return not getattr(sys, "frozen", False)


def _valid_text(value, limit):
    return (isinstance(value, str) and value.strip() and len(value.encode("utf-8")) <= limit
            and not re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", value))


def _run(payload, script=SCRIPT):
    node = _node_executable()
    if not node:
        raise EditError("The Pi document preview is not configured.")
    env = {name: os.environ[name] for name in ("SystemRoot", "WINDIR", "TEMP", "TMP") if name in os.environ}
    try:
        result = subprocess.run([node, str(script)], cwd=ROOT, env=env, check=True, timeout=140,
                                input=json.dumps(payload, ensure_ascii=False).encode("utf-8"), capture_output=True,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        return json.loads(result.stdout)
    except (OSError, subprocess.SubprocessError, ValueError, UnicodeError):
        raise EditError("Pi could not finish the document edit. The original was not changed.") from None


def edit(body, *, runner=None):
    if not isinstance(body, dict) or set(body) - FIELDS:
        raise EditError("Invalid document edit.")
    if not (_valid_text(body.get("request"), 4000) and _valid_text(body.get("text"), 2000)
            and _valid_text(body.get("name"), 240) and _valid_text(body.get("model"), 120)):
        raise EditError("Choose a text or Markdown document up to 2 KB and enter an edit request.")
    if body.get("provider") == "gemini":
        if not cloud_editing_enabled():
            raise EditError("Cloud document editing is available only in the source preview. Pick a supported local model.")
        if (body["model"] != "gemini-3.5-flash-lite" or body.get("consent") is not True
                or body.get("strict_zero_cost") is True or body.get("local_only") is True
                or not _valid_text(body.get("api_key"), 400)):
            raise EditError("Gemini needs a connected Flash model, cloud permission and approval to send the attachment.")
    elif body.get("provider") != "ollama" or "api_key" in body:
        raise EditError("Choose a supported local model or Gemini 3.5 Flash-Lite.")
    result = (runner or _run)(body)
    if not isinstance(result, dict):
        raise EditError("The selected model did not provide an edit.")
    if result.get("status") == "unavailable":
        raise EditError("Pi could not use the selected model. Make sure it is connected and supports tools.")
    proposed = result.get("documentEdit")
    if (result.get("status") != "document-edit-ready" or not isinstance(proposed, dict)
            or proposed.get("name") != body["name"] or proposed.get("before") != body["text"]
            or proposed.get("saved") is not False or not _valid_text(proposed.get("after"),2400)):
        raise EditError("The selected model did not return an edit. The original was not changed.")
    return {"text": proposed["after"], **({"method": "guided-local"} if result.get("method") == "guided-local" else {})}


def agent_stage(body):
    if isinstance(body, dict) and set(body) == {"candidates", "vision"}:
        rows = body["candidates"]
        if (type(body["vision"]) is not bool or not isinstance(rows, list) or not 1 <= len(rows) <= 48
                or any(not isinstance(row, dict) or set(row) != {"modelId", "expectedDigest"}
                       or not _valid_text(row["modelId"], 120)
                       or not isinstance(row["expectedDigest"], str)
                       or not re.fullmatch(r"sha256:[0-9a-f]{64}", row["expectedDigest"]) for row in rows)):
            raise EditError("Invalid local model selection.")
        result = _run(body, ROOT / "run-agent.mjs")
        if not isinstance(result, dict) or not isinstance(result.get("eligible"), list):
            raise EditError("Cannot check local Pi models.")
        return result
    if (not isinstance(body, dict) or set(body) - {"image", "document"} != {"modelId", "prompt", "maxTokens", "expectedDigest"}
            or not _valid_text(body.get("modelId"), 120) or not _valid_text(body.get("prompt"), 16384)
            or ("image" in body and (not isinstance(body["image"], str)
                or not 0 < len(body["image"]) <= 2796204 or not re.fullmatch(r"[A-Za-z0-9+/]+={0,2}", body["image"])))
            or ("document" in body and not _valid_text(body["document"], 12000))
            or type(body.get("maxTokens")) is not int or not 1 <= body["maxTokens"] <= 8192
            or not isinstance(body.get("expectedDigest"), str)
            or not re.fullmatch(r"sha256:[0-9a-f]{64}", body["expectedDigest"])):
        raise EditError("Invalid local agent request.")
    try:
        result = _run(body, ROOT / "run-agent.mjs")
    except EditError:
        raise EditError("Local Pi execution failed or timed out.") from None
    if not isinstance(result, dict) or not isinstance(result.get("agent"), dict):
        raise EditError("Pi needs an installed local model with native tools support and a stable model version.")
    return result
