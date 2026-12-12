import io
import json
import unittest
from urllib.error import HTTPError
from unittest.mock import patch

import app
import providers


class TaskProviderTests(unittest.TestCase):
    def test_local_relay_normalizes_provider_limits_without_guessing_usage(self):
        for status, payload, expected in (
            (400, {"error": {"code": "context_length_exceeded"}}, "MODEL_CONTEXT_LIMIT"),
            (400, {"error": {"message": "context_length_exceeded"}}, None),
            (429, {}, "MODEL_QUOTA_LIMIT"),
        ):
            with self.subTest(status=status, expected=expected), patch.object(
                providers.urllib.request, "urlopen",
                side_effect=HTTPError("https://fixture.example", status, "", {}, io.BytesIO(json.dumps(payload).encode())),
            ):
                with self.assertRaises(providers.ProviderError) as caught:
                    providers._relay_request("openai", "https://fixture.example", {}, {}, "fixture")
                self.assertEqual(caught.exception.code, expected)
                self.assertIsNone(caught.exception.input_tokens)
                self.assertIsNone(caught.exception.output_tokens)

    def test_local_relay_keeps_gemini_thinking_tokens_and_cutoff(self):
        payload = {
            "candidates": [{"finishReason": "MAX_TOKENS", "content": {"parts": [{"text": "partial"}]}}],
            "usageMetadata": {"promptTokenCount": 7, "candidatesTokenCount": 3, "thoughtsTokenCount": 6},
        }
        with patch.object(providers, "_relay_request", return_value=payload):
            result = providers.relay_stage("gemini", "fixture", "Answer", 128, "solve", api_key="fixture-key")
        self.assertEqual(result["stop_reason"], "output-limit")
        self.assertEqual(result["output_tokens"], 9)

    def test_download_does_not_change_the_existing_auto_model(self):
        with patch.dict("os.environ", {"OLLAMA_MODEL": ""}), patch.object(
            providers, "_discovered_local_model", "old:latest"
        ), patch.object(providers, "_installed_local_models", []), patch.object(
            providers, "_installed_local_versions", {}
        ), patch.object(providers, "_ollama_tags", return_value={"new:latest": "", "old:latest": ""}):
            self.assertEqual(providers.discover_local_model(), "old:latest")

    def test_discovery_exposes_all_installed_models(self):
        payload = {"models": [{"name": "tiny:latest"}, {"name": "large:7b"}, {"name": "tiny:latest"}]}
        with patch.dict("os.environ", {"OLLAMA_MODEL": ""}), patch.object(
            providers.urllib.request, "urlopen", return_value=io.BytesIO(json.dumps(payload).encode())
        ):
            self.assertEqual(providers.discover_local_model(), "tiny:latest")
            self.assertEqual(providers.settings()["local_models"], ["tiny:latest", "large:7b"])

    def test_general_ollama_stages_request_json(self):
        response = {"message": {"content": '{"answer":"Hello","handoff":"Hello"}'}, "prompt_eval_count": 10, "eval_count": 12}
        with patch.object(providers, "_relay_request", return_value=response) as request:
            result = providers.relay_stage("ollama", "tiny:latest", "Answer", 1000, "solve")
        self.assertEqual(request.call_args.args[3]["format"], "json")
        self.assertEqual(request.call_args.args[3]["model"], "tiny:latest")
        self.assertEqual(result["output_tokens"], 12)

    def test_pinned_ollama_reply_is_not_forced_to_json_and_keeps_fences(self):
        text = "```json\n{\"requested\":true}\n```"
        response = {"message": {"content": text, "thinking": "not returned"},
                    "prompt_eval_count": 10, "eval_count": 12}
        for model in ("dolphin-phi:2.7b-v2.6", "qwen3:4b", "deepseek-r1:7b"):
            with self.subTest(model=model), patch.object(providers, "_relay_request", return_value=response) as upstream:
                result = providers.relay_stage("ollama", model, "Show JSON as a code block", 420, "reply",
                                               strict_zero_cost=True, local_context=4096)
                body = upstream.call_args.args[3]
                self.assertEqual(body["model"], model)
                self.assertNotIn("format", body)
                self.assertEqual(body["options"], {"num_predict":420, "temperature":0, "num_ctx":4096})
                self.assertEqual(result["text"], text)
                self.assertEqual(result["output_tokens"], 12)
                self.assertNotIn("thinking", result)
                if model.startswith(("qwen3:", "deepseek-r1:")):
                    self.assertIs(body["think"], False)

    def test_quick_qwen_greeting_bounds_generation(self):
        with patch.object(providers, "_relay_request", return_value={}) as request:
            providers.relay_stage("ollama", "qwen3:4b", "Hello!", 1000, "solve", quick_greeting=True)
        body = request.call_args.args[3]
        self.assertEqual(body["format"]["required"], ["answer", "handoff"])
        self.assertEqual(body["messages"][-1], {"role": "user", "content": "Hello!"})
        self.assertEqual(body["messages"][0]["role"], "system")
        self.assertIs(body["think"], False)
        self.assertEqual(body["options"]["num_predict"], 96)
        self.assertEqual(request.call_args.args[5], 30)

    def test_qwen_followup_contract_and_hardware_safe_context(self):
        response = {"message": {"content": '{"answer":"I am HALO.","handoff":"Identified HALO."}'}}
        with patch.object(providers, "_relay_request", return_value=response) as request:
            result = providers.relay_stage("ollama", "qwen3:4b", "whats your name", 420, "solve", local_context=4096)
            body = request.call_args.args[3]
            self.assertIs(body["think"], False)
            self.assertEqual(body["format"]["required"], ["answer", "handoff"])
            self.assertEqual(body["options"], {"num_predict":420,"temperature":0,"num_ctx":4096})
            self.assertEqual(json.loads(result["text"])["answer"], "I am HALO.")
            providers.relay_stage("ollama", "qwen3:4b", "Check the reply", 200, "assess")
            self.assertEqual(request.call_args.args[3]["format"]["required"], ["passed", "explanation", "issues"])
            self.assertEqual(request.call_count, 2)

    def test_installed_deepseek_r1_tags_use_structured_local_stages(self):
        response = {"message": {"thinking": "private trace", "content": '{"answer":"Hi","handoff":"Greeted"}'}}
        for model in ("deepseek-r1:latest", "deepseek-r1:7b"):
            with self.subTest(model=model), patch.object(providers, "_relay_request", return_value=response) as request:
                result = providers.relay_stage("ollama", model, "Say hi", 192, "solve", local_context=4096)
                provider, url, headers, body, actual, timeout = request.call_args.args
                self.assertEqual((provider, url, actual), ("ollama", providers.OLLAMA_URL, model))
                self.assertEqual(headers, {"Content-Type": "application/json"})
                self.assertIs(body["think"], False)
                self.assertFalse(body["stream"])
                self.assertEqual(body["format"]["required"], ["answer", "handoff"])
                self.assertEqual(body["options"], {"num_predict": 192, "temperature": 0, "num_ctx": 4096})
                self.assertEqual(timeout, 90)
                self.assertEqual(json.loads(result["text"]), {"answer": "Hi", "handoff": "Greeted"})
                self.assertEqual(result["auth_source"], "local")

    def test_deepseek_progress_preserves_schema_and_failure(self):
        progress = lambda phase: None
        error = providers.ProviderError("Ollama rejected the request (HTTP 400).", model="deepseek-r1:7b")
        with patch.object(providers, "_local_ollama_with_progress", side_effect=error) as upstream, patch.object(
            providers, "_relay_request"
        ) as other:
            with self.assertRaises(providers.ProviderError) as caught:
                providers.relay_stage("ollama", "deepseek-r1:7b", "Check this", 192, "assess", progress=progress)
            self.assertIs(caught.exception, error)
            body, model, timeout, callback = upstream.call_args.args
            self.assertEqual((model, timeout, callback), ("deepseek-r1:7b", 90, progress))
            self.assertIs(body["think"], False)
            self.assertEqual(body["format"]["required"], ["passed", "explanation", "issues"])
            other.assert_not_called()

    def test_other_deepseek_model_does_not_inherit_r1_controls(self):
        with patch.object(providers, "_relay_request", return_value={}) as request:
            providers.relay_stage("ollama", "deepseek-v3:latest", "Answer", 192, "solve")
            body = request.call_args.args[3]
            self.assertEqual(body["format"], "json")
            self.assertNotIn("think", body)

    def test_openrouter_alias_passes_through_without_changing_other_providers(self):
        model = "~team/model:free"
        response = {"choices": [{"message": {"content": '{"answer":"Mocked"}'}}]}
        with patch.object(providers, "_relay_request", return_value=response) as request:
            providers.relay_stage("openrouter", model, "Answer", 1000, "solve", "fixture")
            self.assertEqual(request.call_args.args[3]["model"], model)
            with self.assertRaisesRegex(ValueError, "valid model identifier"):
                providers.relay_stage("openai", model, "Answer", 1000, "solve", "fixture")
            self.assertEqual(request.call_count, 1)

    def test_desktop_serves_the_shared_task_engine_and_composer_assets(self):
        for url in ["/general-workflow.js", "/task-routing-ui.js", "/task-routing.css", "/composer.css",
                    "/model-catalogue.js"]:
            self.assertIn(url, app.ASSETS)
            self.assertTrue((app.WEB / app.ASSETS[url][0]).is_file())


if __name__ == "__main__":
    unittest.main()
