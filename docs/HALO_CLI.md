# HALO CLI

Give HALO a task with `halo run "task"`. Smart uses the Workbench router and connects directly to a running Ollama with eligible local models installed. Use `--candidate` to narrow the Smart pool, or `--model` to pin one exact model for the run. CLI settings are independent of browser storage. HALO does not save CLI runs to Workbench history.

At the terminal prompt, choose Smart routing or a model. For scripts and piped input, choose explicitly with `--smart` or `--model`. Run `halo help` to see the options.

To install and see the quick start immediately, paste this into PowerShell:

```powershell
npm install -g halo-workbench; if ($LASTEXITCODE -eq 0) { halo help }
```

Run `halo` or `halo help` to see the command guide and detected local models. Run `halo models` to list just the models, or `halo run --help` for all run flags.

In an interactive Smart run, type `/model` to list eligible models, `/model PROVIDER:MODEL` to pin upcoming stages, or `/model smart` to resume automatic selection. The switch takes effect at the next stage boundary. The active request finishes, and the run keeps its existing results and budget. Commands are available while the task is running in a terminal. Runs that read a piped excerpt use stdin for the excerpt.

In the Windows CLI ZIP and source CLI, Smart can retry an interrupted step of a multi-step plan on another eligible model when it detects an output, context or rate limit. It keeps completed work and discards the unfinished draft. A pinned model stays pinned. Your cloud approvals and budget still apply. Unknown usage blocks more cloud requests, and OpenRouter throttling stops the run.

## Local Pi agent

Use the Windows CLI ZIP or a source checkout with Node 22.19+ and `npm ci --prefix tools/pi-harness --ignore-scripts`. The npm release is pending. Choose an installed Ollama model that reports native tool support.

```sh
halo run --agent --smart "Calculate 18 times 24 and explain the result"
halo run --agent --model ollama:MODEL_TAG "Use the calculator to divide 144 by 12"
halo run --agent --smart --image chart.png "Explain the chart"
halo run --agent --smart --document notes.md "Find the launch date"
halo run --agent --smart --image chart.png --document notes.md "Compare the chart with the notes"
```

Replace `ollama:MODEL_TAG` with an exact ID from `halo models`. On Windows, run `.\halo.cmd` from the extracted folder in place of `halo`. Omit the mode to choose interactively. In Smart mode, `/model` changes upcoming stages. Each stage attempt can make up to six local model calls and five tool calls in two minutes. The trace shows actual counts for returned stages. A text answer can have zero tool calls. Use `--json` to inspect `steps[].agent`.

Attachments are optional. Choose one PNG, JPEG or WebP up to 2 MiB and one UTF-8 TXT or Markdown file up to 12,000 bytes. Use quotes around paths containing spaces. HALO reads those files once. Each eligible local model used by Smart can receive the image and request excerpts from the selected text. Pin one model to restrict access to that model. Images require both vision and tool support. The trace counts actual tool calls, including document reads and searches. An image can be processed without a tool call.

Agent mode rejects cloud models, saved connections, relay ports and project excerpt options. The model cannot choose paths, write changes, run a shell or browse. Smart shares completed text handoffs between stages and starts a fresh Pi session for each attempt.

## Run a task

With Node 22 or later, install with `npm install -g halo-workbench`. HALO starts an installed Ollama and lists local models when you run `halo` or `halo models`. If you have no models yet, choose and install one in Ollama. From a source checkout, you can use `node tools/halo-cli.cjs run` in place of `halo run`.

```sh
halo run "Draft a weekly study plan"
halo run --model ollama:qwen3:4b "Draft a weekly study plan"
```

On Windows, the release's `HALO-CLI-Windows-x64.zip` includes Node. From the extracted directory in PowerShell, run `.\halo.cmd run "Draft a weekly study plan"` to connect directly to Ollama. To use Desktop as a relay, start `HALO.exe` and specify its port.

```powershell
.\halo.cmd run --port 18765 "Draft a weekly study plan"
```

## Use a cloud model

Pass `--hosted` to use your own API key with HALO's hosted HTTPS relay, without starting Desktop. Pass `--allow-cloud` for each exact model you approve. For example:

```sh
halo run --hosted --model gemini:gemini-2.5-flash --allow-cloud gemini:gemini-2.5-flash "Draft a weekly study plan"
```

HALO reads the provider's key from the environment or prompts for it without echoing it when a cloud step needs it. Use `GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GROQ_API_KEY`, or `OPENROUTER_API_KEY` for scripts, JSON output, and piped source input. HALO sends the key to its hosted relay for the approved provider request and keeps the key in memory for the run. The relay receives the prompt, any attached excerpt, and any derived results sent to that recipient.

Use `--smart` instead of `--model` to let HALO route between local and explicitly approved cloud models. For a local HALO relay, omit `--hosted` and configure keys in the server environment as before.

## Use a saved account connection

The saved-connection pilot requires the hosted deployment to enable CLI pairing. Once enabled, use one provider connection already saved to your verified HALO account:

```sh
halo run --saved-connection --model gemini:gemini-2.5-flash --allow-cloud gemini:gemini-2.5-flash "Prompt"
```

This pilot is limited to one direct text request. HALO shows the fixed `halo-adhyan-25.vercel.app/cli-pair.html` address and a 10-character code, then opens the system browser when available. Sign in to the existing verified HALO account and approve the exact provider and model shown. The pairing code expires after five minutes, and the in-memory token expires two minutes after redemption or after its first use. HALO does not save or refresh the token or expose the provider key. Removing or rotating that provider connection invalidates the grant. Browser sign-out does not immediately revoke an issued single-use grant.

This feature is planned and is not yet available. The account vault migration and production availability, plus a live test with a verified disposable account, must be confirmed before calling it shipped. CLI account sign-in does not sync browser sessions, prompts, or history.

## Optional project sources and citations

When a task uses source material, opt in by naming approved excerpt ranges on POSIX or piping an exact excerpt on any supported platform. Start the POSIX server with `python app.py --port 8765 --project-root /absolute/path/to/project`. Use the root ID assigned at startup. `p1` denotes the first approved root.

```sh
node tools/halo-cli.cjs run --project p1 --excerpt README.md:1-5 "What is the project for?"
```

```powershell
'The build target is Windows x64.' | .\halo.cmd run --smart --port 18765 --stdin build-notes.md:8-8 "What is the build target?"
```

Source runs send only the selected lines and opaque citation IDs, then validate the answer's citations against those excerpts. Approve up to six project ranges of up to 80 lines, or one piped excerpt of up to 3,000 bytes. The assembled task must fit 4,000 bytes.

## Limits and output

`--local-only` blocks cloud calls. `--strict-zero-cost` permits local routes and explicitly approved, server-verified free OpenRouter routes. `--budget` limits cloud tokens. `--cost-limit` rejects paid routes with unknown prices. This CLI does not import Workbench price overrides. Ctrl+C stops the client and prevents further steps. An already dispatched provider request can finish and incur usage. Use a trusted HALO process with `--port` or the fixed HTTPS relay with `--hosted`.

Human-readable output includes the answer, source ranges, models, route decisions and usage. JSON includes cited ranges and SHA-256 digests of the normalized excerpt text. Exit 0 means a completed answer, 1 means a routing or citation failure, and 2 means invalid input, source, or setup. The CLI exposes no model tools, shell execution, repository writes, or host-assistant integration.
