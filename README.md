# HALO

[Open HALO](https://halo-adhyan-25.vercel.app) · [Download HALO for Windows](https://github.com/Adhyan-25/HALO/releases/latest/download/HALO.exe) · [Setup guide](https://halo-adhyan-25.vercel.app/guide)

**HALO (Hybrid Adaptive Local-first Orchestration)** is a general-purpose AI assistant for coding help, learning, writing, and everyday questions. Chat in one Workbench with local or cloud models. Pick a model for a direct answer, or let **Smart routing** choose among your connected and eligible models and show what it used. Documents are optional: attach them when you want answers grounded in your own material.

Install the [HALO CLI](docs/HALO_CLI.md) with `npm install -g halo-workbench` and run `halo help` for the quick start. HALO starts an installed Ollama and lists local models. Use `halo run "Prompt"` and choose Smart routing or a model in the terminal. [Windows releases](https://github.com/Adhyan-25/HALO/releases) include a separate CLI download with Node bundled.

**Contributing with your own GitHub or Claude Code?** Start at [CLAUDE.md](CLAUDE.md) and the [handoff and release matrix](docs/IMPLEMENTATION_PROGRESS.md#current-handoff).

## Get started

1. **On the web:** Start a draft on [Home](https://halo-adhyan-25.vercel.app/) and choose **Continue** to review it in Workbench. The draft stays in this tab and HALO waits for you to send it. To connect a model first, open [Add models](https://halo-adhyan-25.vercel.app/workbench#models). Use **Model type** to browse local, free cloud, or paid cloud options. To connect a cloud model, choose **Connect a provider** and enter your API key. The hosted site cannot use Ollama installed on your computer.
2. **On Windows:** Download and open `HALO.exe` on Windows 10 or 11 (x64). HALO uses Microsoft WebView2. The EXE does not require a separate Python installation. For local models, open **Add models → Local model fit → Scan this PC**. The scan does not download anything; install Ollama only if you want to run models on your PC. The GitHub EXE is unsigned and may be blocked by Windows Smart App Control; use the web Workbench for cloud models if Windows blocks it.
3. **Send a first message:** Ask why a Python loop skips the last item, make a study plan, or draft an email. Choose **Smart routing** or one connected model next to the composer. Use **+** beside the message box to attach files, check cost and context, or enter Incognito. On phones, the menu opens your chat list and Workbench controls.

The catalogue can be browsed without a key. Connect OpenAI, Anthropic, Google Gemini, Groq, or OpenRouter, or add a supported model by ID. The composer lists configured choices rather than the whole catalogue. A cloud API account, subscription, free tier, and available quota are separate; confirm pricing with the provider before sending a request.

### Try a direct answer and Smart routing

1. In the composer model menu, pick one connected model and ask a simple question. HALO uses that model only.
2. Switch to **Smart routing** and send a task with several parts. HALO can assign demanding steps to a model with more room for the prompt and reply, or with evidence that it can return the required answer format. It checks step outputs and passes the results to steps that need them.
3. Open **Worked for…** to see the models and steps that actually ran. To see time, token counts and estimated cost for an individual stage, expand that stage. To jump back to the latest reply while reading a long chat, choose **Latest**.

## Workbench

| Feature | How to use it |
| --- | --- |
| **One model** | Select a specific model in the composer for one direct request. No plan, model assessment, retry, or model fallback is added by HALO. |
| **Smart routing** | Use it to choose among eligible, connected models. HALO can answer directly or plan several steps, check a step's output, and retry or switch models when needed. When your settings and allowances permit, a different model at least as capable (by price) checks the answer; otherwise the same model checks itself, and the run says so. Open the **Worked for…** or **Stopped after…** row after a reply to see what actually happened. If you change the model or switch between a chosen model and Smart routing, HALO marks the change in the conversation when you next send. |
| **Cost and context** | Use **Tools → Check cost and context** before sending. In **Settings → Advanced settings** adjust the routing pool, task breakdown, fallback, token allowance, or estimated spend limit. HALO can pick local context and reply limits automatically; manual overrides are under Advanced settings. **Strict Zero Cost** restricts routing to eligible local models and verified free OpenRouter text routes. Estimates and limits are not provider billing guarantees. OpenRouter prices apply only to its routes. See [how estimates work](docs/WORKBENCH_ESTIMATES.md). |
| **Readable replies** | Replies support Markdown, scrollable tables, code, equations, and matrices. New answers appear progressively **after** HALO accepts them, rather than streaming raw model tokens or showing drafts. Reduced motion and reopened chats show answers immediately. **Copy** copies the original response text. |
| **Chats** | Start a **New chat**, or use a saved chat's **⋯** menu to pin, unpin, rename, or delete it. You can browse older chats while a reply runs. Older saved chats open read-only; sending from that view starts a new chat. Edit an earlier prompt in the active chat, then choose **Send edited prompt** to branch without changing the original. |
| **Incognito** | Use **Tools → Incognito** for a chat that HALO keeps out of browser storage and its local database. Leaving incognito or reloading clears it. Cloud models still receive the prompts you send, and provider retention is separate. |
| **Delete all history** | In **Settings → Advanced settings → Saved history**, choose **Delete all history** and confirm. The same action is available from **History**. It deletes saved chats, runs, and pins in this browser profile; on HALO Desktop, it also clears saved runs on this computer, including older runs not shown in the list. Accounts, settings, provider keys, and other browser profiles are unaffected. |

## Documents and usage

- **Ask about notes:** Choose **+ → Attach files** and select up to six text, Markdown, or searchable PDF files. **Source mode** quotes matching passages with file, page, or line references. It does not call a model, use your chat history, or upload your notes. Scanned PDFs need text recognition first. See [file limits and tips](docs/HALO_SOURCE_ATTACHMENTS.md).
- **Document analysis** is available for a single text or Markdown file. Pick the model yourself and confirm before sending to the cloud. There is no fallback or saved analysis.
- **Ask about an image:** Paste or attach one PNG, JPEG, or WebP up to 2 MB. A removable preview appears above the message box. Select a connected Gemini 2.5 Flash or Flash-Lite model and confirm before sending the image and question to Google. HALO won’t silently switch models, send earlier messages, or save the image or answer to chat history.
- **Usage** shows recent cloud attempts (including retries) and reported tokens from saved runs, not your provider's bill or balance. **History** offers date ranges and a daily CSV with totals, not prompts or keys. The OpenRouter allowance check reports limits exposed for the connected session or device key; it sends no prompt and does not infer account credits or query a web-vault key. Incognito chats and document analysis are excluded from these saved-run reports.

## Local models, accounts, and updates

- **Find a local model that fits:** Install and open Ollama. In HALO Desktop, open **Add models → Local model fit → Scan this PC**. HALO can suggest a starter model and show an approximate download size. Confirm **Download model** or use a model you already have. In the composer, select the installed model or include it in the Smart routing pool. Fit is an estimate, not a speed or memory guarantee. Downloads can take several gigabytes; downloaded local models can run without a cloud provider. See the [Ollama setup steps](https://halo-adhyan-25.vercel.app/guide#topic-local).
- **Community models in Desktop chat:** Two reviewed Dolphin and Huihui installs display a friendly publisher name and a **Community · Ollama** badge when the exact installed tag and full manifest match. Other installs keep their regular tag. Picking one does not change routing, model permissions, or Incognito.
- **Community inventory:** **Settings → Community models on desktop → Load inventory** reads installed Ollama tags. You can record publisher labels, including an uncensored label, for the exact installed model. HALO does not verify those labels or enable, download, or change routing from this inventory. It is separate from the guided starter-model download. See [what the inventory does](docs/HALO_COMMUNITY_MODELS.md).
- **Provider connections:** A session key stays in the current tab. Windows can optionally remember a device key in Windows Credential Manager. Where the hosted account vault is configured, you can explicitly save an encrypted connection to your HALO account. Connected API keys are kept out of saved run traces. Desktop opens sign-in in the system browser and cannot use web-vault keys in native Workbench. Copying a saved vault key is not part of this release. See [account setup and verification](docs/ACCOUNT_SETUP.md).
- **Update the EXE:** In HALO Desktop, **Update** opens the updater on the current page. Check your installed version or choose **Check for updates**, then **Update & restart** if you want to install an available update. A website deployment does not update the EXE. The [Windows release page](https://github.com/Adhyan-25/HALO/releases/latest) lists published builds.

## Edit a document on Windows

Choose a supported local Ollama model, attach one text or Markdown file (up to 2 KB), and choose **Edit document**. HALO shows the proposed text and lets you download an edited copy. It does not overwrite the original or save the edit to chat history. Compatible models can use Pi's bounded document tools; Qwen3 4B uses a separate guided local edit. The hosted Workbench and cloud models do not offer this editing mode.

## Developer diagnostics and Projects

- **Compatibility checks:** Use **Add models → Developer diagnostics → Check harness compatibility** after configuring models. This shows available provider-declared structured-output support and any verified evidence from that Workbench session. The offline controller example uses a sample with bounded mock search and read tools. This is not a live multi-model agent: the checks do not grant shell, Git, write, or file-upload access to a model.
- **Optional comparisons:** [Compare models and usage](https://halo-adhyan-25.vercel.app/workbench#compare) in Workbench (live requests can incur charges). The compatibility page also offers an offline simulator and synthetic workflow replay; neither measures live quality, usage, or prices. The [reasoning effort explorer](web/effort.html) and [plans and API costs comparison](web/plan-comparison.html) show documented settings and a dated pricing snapshot.
- **Projects:** The [read-only Projects preview](docs/HALO_PROJECTS.md) can show approved text files and local Git branch/commit metadata on supported POSIX systems started with `--project-root`. It does not run Git, write files, or upload your folder. Hosted HALO and the Windows EXE do not offer native folder access.

## Roadmap: CLI smart router and coding plugins

On Windows Desktop, try `/agent Use the calculator to multiply 18 by 24` in a plain chat. In the [Windows CLI ZIP](https://github.com/Adhyan-25/HALO/releases/latest), use `.\halo.cmd run --agent --smart "Calculate 18 times 24"`. These opt-in Pi runs use installed local Ollama models that report native tools support. Attach a PNG, JPEG or WebP and use `/agent Describe this image` with a local model that supports vision and tools. For text, Markdown or searchable PDFs, pick **Local Pi agent** under Document mode to let Pi read and search the selected text. Attachment answers are unsaved. In the CLI, use `--image chart.png` or `--document notes.md`, or combine them. See the [limits and examples](docs/HALO_CLI.md#local-pi-agent). Hosted chat and the published npm version do not run this agent.

Run `halo run "Draft a weekly study plan"` and choose Smart routing or a model. Add `--smart` or `--model PROVIDER:MODEL` to skip the menu. Use `/model` in an interactive Smart run to change upcoming stages. Excerpts and citations apply only when you opt into project sources. See the [CLI guide](docs/HALO_CLI.md) and the [routing milestones](docs/HALO_FEATURE_ROADMAP.md#smart-routing-milestones). Codex and Claude Code integrations remain planned.

[Broader feature roadmap](docs/HALO_FEATURE_ROADMAP.md)

## Run or build from source

The local service requires Python 3.10 or newer. To test searchable PDFs, use Node 22 and stage the pinned PDF worker:

```sh
git clone https://github.com/Adhyan-25/HALO.git
cd HALO
npm ci --ignore-scripts
npm run stage:pdf
python app.py
```

Open [http://127.0.0.1:8765](http://127.0.0.1:8765) if the browser does not open. For details on hosted authentication and mail setup, see [Account setup](docs/ACCOUNT_SETUP.md).

To build the portable EXE on Windows x64:

```powershell
python -m venv .desktop-venv
.\.desktop-venv\Scripts\python.exe -m pip install -r requirements-desktop.txt
.\.desktop-venv\Scripts\python.exe tools/build_desktop.py
```

The build writes `dist/HALO.exe`, SHA-256 checksums, and third-party notices. Local run history is stored in SQLite at `~/.relay-workbench/runs.sqlite3` unless `RELAY_DATA_DIR` is set. The WebView profile and preferences are kept separately from the executable.

## Verification

With Python Playwright and Chromium installed, run these credential-free checks from the repository root:

```sh
python tests/browser_public_release.py
python tests/browser_workbench_chat_privacy.py
python tests/browser_workbench_clear_history.py
python tests/browser_workbench_documents.py
npm run stage:pdf
PYTHONPATH=. python tests/browser_workbench_pdf_source.py
python tests/browser_workbench_reply_reveal.py
python tests/browser_workbench_metrics.py
```

The fixtures exercise the local pages, routing and provider responses with synthetic inputs, and history behavior against temporary data. They do not prove a live cloud key, email delivery, a particular Vercel deployment, provider charges, or a particular Windows/WebView2 release build. Check those separately before calling a release verified. 
