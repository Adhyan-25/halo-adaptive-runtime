"""Relay local workbench. Start with python app.py."""
import argparse
import json
import logging
import os
import re
import socket
import sqlite3
import threading
import webbrowser
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from providers import (
    ProviderError, discover_local_model, openrouter_free_route, openrouter_key_allowance, openrouter_key_status,
    relay_stage, server_providers, settings,
)
from credential_store import CredentialStore, CredentialStoreUnavailable
import local_models
import projects
import pi_document


WEB = Path(__file__).resolve().parent / "web"
DATA = Path(os.environ.get("RELAY_DATA_DIR", Path.home() / ".relay-workbench"))
RUN_LOCK = threading.Lock()
CREDENTIAL_STORE = CredentialStore()
ASSETS = {"/": ("index.html", "text/html"), "/workbench": ("workbench.html", "text/html"),
          "/why-halo": ("why-halo.html", "text/html"), "/why-halo/": ("why-halo.html", "text/html"),
          "/why-halo.html": ("why-halo.html", "text/html"),
          "/why-halo.css": ("why-halo.css", "text/css"),
          "/why-halo.js": ("why-halo.js", "text/javascript"),
          "/theme-init.js": ("theme-init.js", "text/javascript"),
          "/account": ("account.html", "text/html"),
          "/account.js": ("account.js", "text/javascript"),
          "/account.css": ("account.css", "text/css"),
          "/admin": ("admin.html", "text/html"), "/admin/": ("admin.html", "text/html"),
          "/admin.html": ("admin.html", "text/html"),
          "/admin-nav.js": ("admin-nav.js", "text/javascript"),
          "/admin.js": ("admin.js", "text/javascript"), "/admin.css": ("admin.css", "text/css"),
          "/model-catalogue.js": ("model-catalogue.js", "text/javascript"),
          "/model-history.js": ("model-history.js", "text/javascript"),
          "/local-fit.js": ("local-fit.js", "text/javascript"),
          "/local-model-inventory.js": ("local-model-inventory.js", "text/javascript"),
          "/catalogue.css": ("catalogue.css", "text/css"),
          "/motion-polish.css": ("motion-polish.css", "text/css"),
          "/scroll-reveal.js": ("scroll-reveal.js", "text/javascript"),
          "/general-workflow.js": ("general-workflow.js", "text/javascript"),
          "/task-templates.js": ("task-templates.js", "text/javascript"),
          "/effort.html": ("effort.html", "text/html"),
          "/effort.css": ("effort.css", "text/css"),
          "/effort-data.js": ("effort-data.js", "text/javascript"),
          "/benchmark-data.js": ("benchmark-data.js", "text/javascript"),
          "/benchmark-explorer.js": ("benchmark-explorer.js", "text/javascript"),
          "/effort.js": ("effort.js", "text/javascript"),
          "/plan-comparison.html": ("plan-comparison.html", "text/html"),
          "/plan-comparison.css": ("plan-comparison.css", "text/css"),
          "/task-routing-ui.js": ("task-routing-ui.js", "text/javascript"),
          "/provider-key-store.js": ("provider-key-store.js", "text/javascript"),
          "/routing-preferences.js": ("routing-preferences.js", "text/javascript"),
          "/task-routing.css": ("task-routing.css", "text/css"),
          "/composer.css": ("composer.css", "text/css"),
          "/app.js": ("app.js", "text/javascript"), "/home.js": ("home.js", "text/javascript"),
          "/home.css": ("home.css", "text/css"), "/style.css": ("style.css", "text/css"),
          "/guide": ("guide.html", "text/html"), "/guide/": ("guide.html", "text/html"),
          "/guide.html": ("guide.html", "text/html"), "/guide.css": ("guide.css", "text/css"),
          "/guide.js": ("guide.js", "text/javascript"),
          "/cloud-usage.js": ("cloud-usage.js", "text/javascript"),
          "/desktop-updates.js": ("desktop-updates.js", "text/javascript"),
          "/desktop-updates.css": ("desktop-updates.css", "text/css"),
          "/halo-logo.svg": ("halo-logo.svg", "image/svg+xml"),
          "/halo-wordmark.svg": ("halo-wordmark.svg", "image/svg+xml"),
          "/halo-favicon.svg": ("halo-favicon.svg", "image/svg+xml"),
          "/halo-orbit.js": ("halo-orbit.js", "text/javascript"),
          "/halo-loader.js": ("halo-loader.js", "text/javascript"),
          "/halo-loading-performance.css": ("halo-loading-performance.css", "text/css"),
          "/halo-brand.css": ("halo-brand.css", "text/css"),
          "/dark-theme.css": ("dark-theme.css", "text/css"),
          "/theme.js": ("theme.js", "text/javascript")}
ASSETS["/pdf-source.mjs"] = ("pdf-source.mjs", "text/javascript")
for _pdf_asset in ("pdf.min.mjs", "pdf.worker.min.mjs", "ready.json"):
    ASSETS[f"/vendor/halo-pdf/{_pdf_asset}"] = (
        f"vendor/halo-pdf/{_pdf_asset}", "application/json" if _pdf_asset.endswith(".json") else "text/javascript"
    )
ASSETS["/answer-markdown.js"] = ("answer-markdown.js", "text/javascript")
ASSETS["/vendor/markdown-it-15.0.3.min.js"] = ("vendor/markdown-it-15.0.3.min.js", "text/javascript")
ASSETS["/vendor/katex-0.19.1.min.js"] = ("vendor/katex-0.19.1.min.js", "text/javascript")
ASSETS["/minimal.css"] = ("minimal.css", "text/css")

ASSETS["/harness.html"] = ("harness.html", "text/html")
ASSETS["/harness.css"] = ("harness.css", "text/css")
ASSETS["/harness-capabilities.js"] = ("harness-capabilities.js", "text/javascript")
ASSETS["/harness-controller.js"] = ("harness-controller.js", "text/javascript")
ASSETS["/harness-page.js"] = ("harness-page.js", "text/javascript")
ASSETS["/routing-what-if.js"] = ("routing-what-if.js", "text/javascript")


@contextmanager
def database():
    # sqlite3's `with` only commits; close too, or the file stays locked on Windows until GC runs.
    db = sqlite3.connect(DATA / "runs.sqlite3", timeout=8)
    try:
        with db:
            yield db
    finally:
        db.close()


def recent(limit=40):
    with database() as db:
        rows = db.execute("SELECT payload FROM runs ORDER BY seq DESC LIMIT ?", (limit,))
        return [json.loads(row[0]) for row in rows]


def hosted_account_url(*, desktop=False):
    """Open the official or owner-configured account page in the system browser."""
    default_origin = "https://halo-adhyan-25.vercel.app" if desktop else ""
    try:
        origin = urlsplit(os.environ.get("HALO_ACCOUNT_ORIGIN", default_origin).strip())
        if (origin.scheme == "https" and origin.hostname and origin.username is None
                and origin.password is None and origin.path in ("", "/")
                and not origin.query and not origin.fragment
                and not any(c.isspace() or c in "\\@" for c in origin.netloc)):
            return f"https://{origin.netloc}/account"
    except ValueError:
        pass
    return None


class Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        logging.getLogger("relay.http").debug(format, *args)

    def respond(self, code, payload, mime="application/json"):
        data = payload if isinstance(payload, bytes) else json.dumps(payload, allow_nan=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if self.path == "/account":
            self.send_header("Referrer-Policy", "no-referrer")
        if self.path == "/vendor/halo-pdf/pdf.worker.min.mjs":
            self.send_header("Content-Security-Policy", "default-src 'none'; script-src 'self'; connect-src 'none'; object-src 'none'")
        else:
            self.send_header("Content-Security-Policy", "default-src 'self'; connect-src 'self' https://openrouter.ai/api/v1/models; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'")
        self.end_headers()
        self.wfile.write(data)

    def local_request(self):
        port = self.server.server_port
        host = self.headers.get("Host", "")
        origin = self.headers.get("Origin")
        if host in (f"127.0.0.1:{port}", f"localhost:{port}") and origin in (None, "http://" + host):
            return True
        self.respond(403, {"error": "Open Relay from its local address."})
        return False

    def do_GET(self):
        if not self.local_request():
            return
        if self.path.partition("?")[0] in ("/api/projects","/api/projects/files","/api/projects/read"):
            return self.project_response()
        if self.path == "/api/account":
            url = hosted_account_url(desktop=getattr(self.server, "desktop", False))
            self.respond(200, {"state": "external" if url else "unavailable"})
        elif self.path == "/api/admin":
            self.respond(503, {"state": "unavailable", "error": "Admin tools are available only on the authenticated HALO website."})
        elif self.path == "/api/provider-credentials":
            try:
                self.respond(200, {"available": True, "keys": CREDENTIAL_STORE.list()})
            except CredentialStoreUnavailable:
                self.respond(503, {"available": False, "keys": {}})
        elif self.path == "/api/state":
            self.respond(200, {"runs": recent(), "settings": settings()})
        elif self.path == "/api/models":
            discover_local_model()
            cfg = settings()
            self.respond(200, {key: cfg[key] for key in ("local_model", "local_models", "local_model_versions")})
        elif self.path == "/api/updates" and getattr(self.server, "updater", None):
            self.respond(200, self.server.updater.snapshot())
        elif self.path == "/api/relay":
            self.respond(200, {
                "runtime": "local",
                "pi_document_preview": pi_document.available(),
                "pi_agent": pi_document.available() and all((pi_document.ROOT / name).is_file() for name in ("run-agent.mjs", "agent.mjs")),
                "pi_document_cloud": pi_document.available() and pi_document.cloud_editing_enabled(),
                "desktop": bool(getattr(self.server, "desktop", False)),
                "desktop_updates": getattr(self.server, "updater", None) is not None,
                "server_providers": server_providers(),
                "local_model": settings()["local_model"],
                "local_models": settings()["local_models"],
                "local_model_versions": settings()["local_model_versions"],
            })
        elif self.path == "/api/local-model-inventory" and getattr(self.server, "desktop", False):
            if self.headers.get("Sec-Fetch-Site") not in (None, "none", "same-origin"):
                return self.respond(403, {"error": "Open the inventory from HALO Desktop."})
            self.respond(200, local_models.installed_inventory())
        elif self.path == "/api/local-models/setup":
            if not getattr(self.server, "desktop", False):
                return self.respond(404, {"error": "Model setup is available in HALO Desktop."})
            if (self.headers.get("X-HALO-Setup") != "1"
                    or self.headers.get("Sec-Fetch-Site") not in (None, "same-origin")):
                return self.respond(403, {"error": "Open Model setup from HALO Desktop."})
            self.respond(200, local_models.desktop_setup())
        elif self.path == "/api/local-models":
            self.respond(200, local_models.overview())
        elif self.path in ASSETS:
            filename, mime = ASSETS[self.path]
            asset = WEB / filename
            if filename.startswith("vendor/halo-pdf/") and not asset.is_file():
                return self.respond(404, {"error": "PDF support is not staged in this build."})
            content = asset.read_bytes()
            if mime == "text/html" and getattr(self.server, "desktop", False):
                content = content.replace(b"<html ", b"<html data-halo-desktop ", 1)
                # Mark as hidden in the first document, not after runtime bootstrap.
                content = content.replace(b"<a data-halo-install ", b"<a hidden data-halo-install ")
                if filename != "workbench.html" and getattr(self.server, "updater", None) is not None:
                    # Public pages use the same in-place updater as the Workbench.
                    nav = b'<div class="halo-nav-actions">'
                    button = (b'<button type="button" id="updates-open" class="updates-nav" '
                              b'data-public-desktop-updates aria-haspopup="dialog" aria-controls="desktop-updates-dialog">'
                              b'Update</button>')
                    if nav in content:
                        content = content.replace(nav, nav + button, 1)
                    elif filename in ("effort.html", "harness.html"):
                        theme = b'<button class="theme-toggle"' if filename == "harness.html" else b'<button type="button" class="theme-toggle"'
                        content = content.replace(theme, button + theme, 1)
                    if button in content:
                        assets = (b'<link rel="stylesheet" href="/desktop-updates.css">'
                                  b'<script defer src="/desktop-updates.js"></script>')
                        content = content.replace(b"</head>", assets + b"</head>", 1)
            self.respond(200, content, mime)
        else:
            self.respond(404, {"error": "Unknown route."})

    def project_response(self):
        if (self.headers.get("X-HALO-Project") != "read-only" or
            self.headers.get("Sec-Fetch-Site") not in (None, "same-origin")):
            return self.respond(403, {"error":"Open Projects from the local HALO Workbench."})
        path, _, query = self.path.partition("?")
        roots = self.server.project_roots
        try:
            if len(query)>2048:
                raise ValueError
            values=parse_qs(query,strict_parsing=True,max_num_fields=2,keep_blank_values=True)
            expected=set() if path=="/api/projects" else {"project"} if path.endswith("/files") else {"project","path"}
            if set(values)!=expected or any(len(value)!=1 for value in values.values()):
                raise ValueError
        except ValueError:
            return self.respond(400, {"error":"Choose a project and valid relative path."})
        if path=="/api/projects":
            return self.respond(200, {"projects":[{"id":key,"name":root.name,"git":root.git()} for key,root in roots.items()]})
        root=roots.get(values["project"][0])
        if root is None:
            return self.respond(404, {"error":"Project is not approved for this HALO process."})
        try:
            data=root.files() if path.endswith("/files") else root.read(values["path"][0])
            return self.respond(200,data)
        except projects.ProjectError as error:
            return self.respond(400, {"error":str(error)})

    def _read_json(self, limit):
        length = int(self.headers.get("Content-Length", "0"))
        if self.headers.get_content_type() != "application/json" or not 0 < length <= limit:
            raise ValueError("Send a JSON request body.")
        return json.loads(self.rfile.read(length))

    def stream_local_relay(self, args, digest, effort):
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True

        def event(payload):
            try:
                self.wfile.write(json.dumps(payload, allow_nan=False).encode() + b"\n")
                self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError):
                # Stop working once the Workbench has disconnected.
                raise ConnectionAbortedError from None

        try:
            event({"phase": "accepted"})
            try:
                result = relay_stage(*args, expected_local_digest=digest,
                                     progress=lambda phase: event({"phase": phase}), **effort)
            except ProviderError as exc:
                error = {"error": str(exc), "status": getattr(exc, "http_status", 502)}
                if exc.code:
                    error["code"] = exc.code
                event(error)
            except (ValueError, TypeError, UnicodeError):
                event({"error": "The local model request was invalid or could not be prepared.", "status": 400})
            else:
                event({"result": result})
        except ConnectionAbortedError:
            pass

    def do_POST(self):
        if not self.local_request():
            return
        if self.path in ("/api/pi-document-edit", "/api/pi-agent"):
            agent = self.path == "/api/pi-agent"
            if not pi_document.available():
                return self.respond(404, {"error": "Pi execution is not enabled." if agent else "Pi document editing is not enabled."})
            if (self.headers.get("Origin") != "http://" + self.headers.get("Host", "")
                    or self.headers.get("Sec-Fetch-Site") not in (None, "same-origin")):
                return self.respond(403, {"error": "Open Workbench to use Pi." if agent else "Open Workbench to edit a document."})
            try:
                payload = self._read_json(3000000 if agent else 18000)
                if not RUN_LOCK.acquire(blocking=False):
                    return self.respond(409, {"error": "Another HALO task is running."})
                try:
                    result = pi_document.agent_stage(payload) if agent else pi_document.edit(payload)
                finally:
                    RUN_LOCK.release()
                return self.respond(200, result)
            except pi_document.EditError as exc:
                return self.respond(400, {"error": str(exc)})
            except (ValueError, UnicodeError, TypeError):
                return self.respond(400, {"error": "Invalid Pi request." if agent else "Invalid document edit."})
        if self.path == "/api/desktop-appearance":
            appearance = getattr(self.server, "desktop_appearance", None)
            if not getattr(self.server, "desktop", False) or appearance is None:
                return self.respond(404, {"applied": False})
            if (self.headers.get("Origin") != "http://" + self.headers.get("Host", "")
                    or self.headers.get("Sec-Fetch-Site") not in (None, "same-origin")):
                return self.respond(403, {"applied": False})
            try:
                body = self._read_json(64)
                if not isinstance(body, dict) or set(body) != {"theme"} or body["theme"] not in ("light", "dark"):
                    return self.respond(400, {"applied": False})
                return self.respond(200, {"applied": appearance(body["theme"])})
            except (ValueError, UnicodeError, TypeError):
                return self.respond(400, {"applied": False})
        if self.path == "/api/desktop-hardware":
            if not getattr(self.server, "desktop", False):
                return self.respond(404, {"error": "Hardware scan is available in HALO Desktop."})
            if (self.headers.get("Origin") != "http://" + self.headers.get("Host", "")
                    or self.headers.get("Sec-Fetch-Site") not in (None, "same-origin")):
                return self.respond(403, {"error": "Start a hardware scan from HALO Desktop."})
            return self.respond(200, {"hardware": local_models.hardware()})
        if self.path == "/api/account":
            if self.headers.get("Origin") != "http://" + self.headers.get("Host", ""):
                return self.respond(403, {"error": "Open the account page from HALO."})
            url = hosted_account_url(desktop=getattr(self.server, "desktop", False))
            if not url:
                return self.respond(503, {"error": "HALO accounts are unavailable here. You can continue as a guest."})
            try:
                if self._read_json(256) != {"action": "open"}:
                    raise ValueError()
            except (ValueError, UnicodeError):
                return self.respond(400, {"error": "Invalid account request."})
            try:
                opened = webbrowser.open(url, new=2)
            except (OSError, webbrowser.Error):
                opened = False
            if not opened:
                return self.respond(503, {"error": "Could not open your web browser."})
            return self.respond(200, {"message": "Continue in your web browser."})
        if self.path in ("/api/provider-credentials", "/api/provider-credentials/delete"):
            try:
                body = self._read_json(4096)
                if not isinstance(body, dict):
                    raise ValueError("Expected a JSON object.")
                if self.path.endswith("/delete"):
                    if set(body) != {"provider"}:
                        raise ValueError("Invalid credential request.")
                    CREDENTIAL_STORE.delete(body["provider"])
                    return self.respond(200, {"removed": True})
                if set(body) != {"provider", "api_key"}:
                    raise ValueError("Invalid credential request.")
                CREDENTIAL_STORE.set(body["provider"], body["api_key"])
                return self.respond(200, {"saved": True})
            except CredentialStoreUnavailable:
                return self.respond(503, {"error": "Windows Credential Manager is unavailable. The key stays in this tab only."})
            except (ValueError, TypeError, UnicodeError) as exc:
                return self.respond(400, {"error": str(exc)})
        if self.path in ("/api/updates/check", "/api/updates/install"):
            updater = getattr(self.server, "updater", None)
            if updater is None:
                return self.respond(404, {"error": "Updates are available in HALO Desktop."})
            try:
                if not isinstance(self._read_json(1024), dict):
                    raise ValueError("Expected a JSON object.")
                if self.path.endswith("/install") and RUN_LOCK.locked():
                    return self.respond(409, {"error": "Wait for the current task to finish before updating."})
                return self.respond(200, updater.install() if self.path.endswith("/install") else updater.check())
            except (ValueError, TypeError, UnicodeError) as exc:
                return self.respond(400, {"error": str(exc)})
        if self.path == "/api/relay":
            updater = getattr(self.server, "updater", None)
            if updater and updater.snapshot()["state"] in ("downloading", "installing"):
                return self.respond(409, {"error": "HALO is updating. Start a new task after it restarts."})
            try:
                image_request = self.headers.get("X-HALO-Image") == "1"
                body = self._read_json(3_050_000 if image_request else 200000)
                if not isinstance(body, dict):
                    raise ValueError("Expected a JSON object.")
                if not image_request and ("image" in body or "image_cloud_consent" in body):
                    raise ValueError("Use HALO’s image attachment send flow.")
                if image_request:
                    if (self.headers.get("Origin") != "http://" + self.headers.get("Host", "")
                            or self.headers.get("Sec-Fetch-Site") not in (None, "same-origin")):
                        return self.respond(403, {"error": "Send the image from HALO Workbench."})
                    fields = {"provider", "model", "prompt", "stage", "max_output_tokens", "api_key",
                              "strict_zero_cost", "image", "image_cloud_consent"}
                    if (body.keys() - fields or body.get("image_cloud_consent") is not True
                            or not isinstance(body.get("image"), dict)):
                        raise ValueError("Confirm sending one image to the selected model. No fallback was used.")
                if body.get("action") == "validate_openrouter_key":
                    return self.respond(200, openrouter_key_status(body.get("api_key")))
                if body.get("action") == "check_openrouter_allowance":
                    if set(body) != {"action", "api_key"}:
                        raise ValueError("Allowance checks need an explicit OpenRouter API key only.")
                    return self.respond(200, openrouter_key_allowance(body["api_key"]))
                strict = body.get("strict_zero_cost", False)
                if not isinstance(strict, bool):
                    raise ValueError("Strict Zero Cost must be a boolean.")
                provider = str(body.get("provider", "")).strip()
                model = str(body.get("model", "")).strip()
                effort = {"image": body["image"]} if image_request else {}
                if "reasoning_effort" in body:
                    if not isinstance(body["reasoning_effort"], str):
                        raise ValueError("Reasoning effort must be low, medium, or high.")
                    effort["reasoning_effort"] = body["reasoning_effort"]
                if "quick_greeting" in body:
                    if body["quick_greeting"] is not True or provider != "ollama" or body.get("stage") != "solve":
                        raise ValueError("Quick greetings require a local Ollama solve request.")
                    effort["quick_greeting"] = True
                if "local_context" in body:
                    context_limit = body["local_context"]
                    if provider != "ollama" or type(context_limit) is not int or not 1024 <= context_limit <= 32768:
                        raise ValueError("Local context must be between 1,024 and 32,768 tokens for Ollama.")
                    effort["local_context"] = context_limit
                digest = body.get("expected_local_digest")
                fields_for_local = {"expected_local_digest", "quick_greeting", "local_context"} if provider == "ollama" else set()
                if digest is not None and (provider != "ollama" or not isinstance(digest, str)
                                           or re.fullmatch(r"sha256:[a-f0-9]{64}", digest) is None):
                    raise ValueError("Expected a verified local Ollama digest.")
                if strict or openrouter_free_route(provider, model):
                    fields = {"provider", "model", "prompt", "max_output_tokens", "stage", "api_key", "strict_zero_cost"}
                    if body.keys() - fields - fields_for_local:
                        raise ValueError("Strict Zero Cost accepts only a single text model and no add-ons or fallbacks.")
                args = (provider, model, str(body.get("prompt", "")), int(body.get("max_output_tokens", 1200)),
                        str(body.get("stage", "solve")), body.get("api_key"), strict)
                if not RUN_LOCK.acquire(blocking=False):
                    return self.respond(409, {"error": "A model request is already running. Wait for it to finish."})
                try:
                    if provider == "ollama" and self.headers.get("Accept") == "application/x-ndjson":
                        return self.stream_local_relay(args, digest, effort)
                    result = relay_stage(*args, expected_local_digest=digest, **effort)
                finally:
                    RUN_LOCK.release()
                return self.respond(200, result)
            except ProviderError as exc:
                status = getattr(exc, "http_status", 502)
                error = {"error": str(exc)}
                if exc.code:
                    error["code"] = exc.code
                return self.respond(status, getattr(exc, "throttle", None) or error)
            except (ValueError, TypeError, UnicodeError) as exc:
                return self.respond(400, {"error": str(exc)})
        if self.path in ("/api/local-models/pull", "/api/local-models/cancel"):
            if not getattr(self.server, "desktop", False):
                return self.respond(404, {"error": "Model setup is available in HALO Desktop."})
            if (self.headers.get("Origin") != "http://" + self.headers.get("Host", "")
                    or self.headers.get("Sec-Fetch-Site") not in (None, "same-origin")):
                return self.respond(403, {"error": "Start Model setup from HALO Desktop."})
            try:
                body = self._read_json(1024)
                if self.path.endswith("/cancel") and body == {}:
                    return self.respond(200, local_models.PULLS.cancel())
                if self.path.endswith("/pull") and isinstance(body, dict) and set(body) == {"model"}:
                    return self.respond(200, local_models.start_desktop_pull(body["model"]))
                return self.respond(400, {"error": "Choose a recommended model before downloading."})
            except (ValueError, UnicodeError) as exc:
                return self.respond(400, {"error": str(exc)})
        if self.path in ("/api/history/delete", "/api/history/clear"):
            if (self.headers.get("Origin") != "http://" + self.headers.get("Host", "")
                    or self.headers.get("Sec-Fetch-Site") not in (None, "same-origin")):
                return self.respond(403, {"error": "Delete history from the local HALO Workbench."})
            if self.path == "/api/history/clear":
                try:
                    if self._read_json(1024) != {"confirmation": "delete-all-history"}:
                        raise ValueError()
                except (ValueError, UnicodeError):
                    return self.respond(400, {"error": "Confirm deletion of all local history."})
                if not RUN_LOCK.acquire(blocking=False):
                    return self.respond(409, {"error": "Wait until the current task finishes before deleting history."})
                try:
                    with database() as db:
                        db.execute("PRAGMA secure_delete=ON")
                        db.execute("DELETE FROM runs")
                except sqlite3.Error:
                    return self.respond(500, {"error": "Could not delete local history."})
                finally:
                    RUN_LOCK.release()
                return self.respond(200, {"ok": True})
            try:
                body = self._read_json(12000)
                if not isinstance(body, dict) or set(body) != {"conversation_id", "run_ids"}:
                    raise ValueError()
                conversation_id, run_ids = body["conversation_id"], body["run_ids"]
                def valid_id(value):
                    return isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9-]{1,120}", value)
                if ((conversation_id is not None and not valid_id(conversation_id))
                        or not isinstance(run_ids, list) or not 1 <= len(run_ids) <= 50
                        or not all(valid_id(value) for value in run_ids)):
                    raise ValueError()
                marks = ",".join("?" for _ in run_ids)
                with database() as db:
                    db.execute("PRAGMA secure_delete=ON")
                    # Explicit IDs cover older runs without conversation metadata.
                    # Never delete a run assigned to a different known conversation.
                    db.execute(f"""
                        DELETE FROM runs
                        WHERE CASE WHEN json_valid(payload) THEN (
                            json_extract(payload, '$.conversation_id') = ?
                            OR (json_extract(payload, '$.id') IN ({marks})
                                AND json_extract(payload, '$.conversation_id') IS NULL)
                        ) ELSE 0 END
                    """, (conversation_id, *run_ids))
                return self.respond(200, {"ok": True})
            except (ValueError, UnicodeError):
                return self.respond(400, {"error": "Invalid history delete target."})
            except sqlite3.Error:
                return self.respond(500, {"error": "Could not delete local history."})
        if self.path == "/api/record":
            try:
                run = self._read_json(3000000)
                if not isinstance(run, dict) or not isinstance(run.get("id"), str):
                    raise ValueError("Expected a run payload.")
                with database() as db:
                    db.execute("INSERT INTO runs(payload) VALUES (?)", (json.dumps(run),))
                return self.respond(200, {"ok": True})
            except (ValueError, UnicodeError) as exc:
                return self.respond(400, {"error": str(exc)})
        return self.respond(404, {"error": "Unknown route."})


class LocalHTTPServer(ThreadingHTTPServer):
    # Give WebView2 room to queue parallel stylesheet and script requests at startup.
    request_queue_size = 32

    # Windows SO_REUSEADDR permits two apps to bind the same address, producing
    # unpredictable replies instead of a useful "port in use" startup error.
    allow_reuse_address = os.name != "nt"

    def server_bind(self):
        if os.name == "nt":
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def create_server(port=8765, *, project_roots=()):
    """Initialize persistent data and bind Relay to this computer."""
    approved_projects = projects.approve_roots(project_roots)
    discover_local_model()
    DATA.mkdir(parents=True, exist_ok=True)
    with database() as db:
        db.execute("CREATE TABLE IF NOT EXISTS runs(seq INTEGER PRIMARY KEY, payload TEXT NOT NULL)")
    server = LocalHTTPServer(("127.0.0.1", port), Handler)
    server.project_roots = approved_projects
    return server


def main():
    parser = argparse.ArgumentParser(description="Start the Relay workbench")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--cpu", action="store_true", help="Ask Ollama to use CPU inference")
    parser.add_argument("--project-root", action="append", default=[], metavar="DIR",
                        help="Approve a POSIX folder for read-only local Projects access (repeatable)")
    args = parser.parse_args()
    if args.cpu:
        os.environ["RELAY_OLLAMA_CPU"] = "1"
    try:
        server = create_server(args.port, project_roots=args.project_root)
    except projects.ProjectError as error:
        parser.error(str(error))
    with server:
        url = f"http://127.0.0.1:{server.server_port}"
        print(f"Relay is running at {url}. Press Ctrl+C to stop.", flush=True)
        if not args.no_browser:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
