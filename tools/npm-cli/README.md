# HALO CLI

Install with Node.js 22.19 or later, then open the quick start:

```powershell
npm install -g halo-workbench; if ($LASTEXITCODE -eq 0) { halo help }
```

Run `halo` or `halo help` to see the quick start and local models. HALO starts Ollama if installed. Use `halo models` to list models or `halo run --help` for all options. With a local Ollama model installed, run:

```sh
halo run "Draft a weekly study plan"
```

For local calculator access with a tool-capable Ollama model, run `halo run --agent --smart "Use the calculator to multiply 12 by 18"`. Use `--model ollama:MODEL_TAG` instead of `--smart` to pin a model. Add `--image chart.png` or `--document notes.md` to include selected files. Images require local vision and native tool support. Document tools read and search the selected text. Agent mode cannot browse folders, write files, run a shell or call cloud models.

For cloud models, add `--hosted --allow-cloud PROVIDER:MODEL` to use HALO's hosted relay with your own key. The CLI reads the provider's key from the environment or prompts without echoing it. For approved project roots, use a local HALO server. If you use [HALO Desktop](https://github.com/Adhyan-25/HALO/releases) as your relay, use port 18765:

```sh
halo run --port 18765 "Draft a weekly study plan"
```

Choose Smart routing or an installed model at the prompt. Use `--smart` to select automatic routing or `--model ollama:qwen3:4b` to pin that model if installed. During an interactive Smart run, enter `/model` to list eligible models or `/model PROVIDER:MODEL` to switch at the next stage. Run `halo help` for commands and options.

The saved-connection pilot requires an enabled hosted deployment, an existing verified HALO account, and browser approval of the exact provider and model for one direct text request.

See the [HALO CLI guide](https://github.com/Adhyan-25/HALO/blob/main/docs/HALO_CLI.md) for cloud opt-in and other options.
