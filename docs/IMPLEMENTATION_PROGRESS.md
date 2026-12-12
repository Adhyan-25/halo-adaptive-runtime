# HALO implementation progress

## Current handoff

**Product direction:** HALO is an everyday AI assistant with direct local or cloud chat, Smart routing and visible model choices. Coding help, learning, writing and everyday questions are primary; attachments, usage controls and developer diagnostics are optional. The Windows document editor is not a general repo-editing agent.

### Recovered worktree changes

The reasoning effort page now imports local [benchmark JSON](BENCHMARK_DATA.md) for session-only comparisons. Routing ignores imported data. The provider hint migration expands the four-character constraint to include letters, digits, underscores and hyphens. Existing databases require the migration before those new suffixes can be saved.

### Local Pi execution

Windows Workbench accepts `/agent PROMPT` and the CLI accepts `halo run --agent "PROMPT"`. Both opt into fresh local-only Pi stages. The hosted Workbench rejects the command before dispatch. The source Workbench uses the existing Pi preview flag. CLI package staging includes Pi, with npm publication still pending.

The [shared router](../web/general-workflow.js) owns direct pins, Smart selection, step dependencies, validation, assessment and continuation. [Pi](../tools/pi-harness/agent.mjs) owns a fresh tool loop per stage attempt. Pi can calculate and, for selected text, read a bounded section or search for a literal string. The loop has a 120-second deadline, a 16 KiB prompt cap, 32 KiB serialized message cap, six model calls and five tool calls per attempt. The router's 36-attempt ceiling still applies across a run. Each stage receives its own copy of the selected inputs and completed dependency handoffs. Tool transcripts stay within the attempt. Models cannot choose filesystem paths, run shells, browse or approve changes.

The [CLI](HALO_CLI.md#local-pi-agent) can combine one selected image and one text file. Desktop accepts an image with `/agent` or selected text, including extracted PDF pages, through the Local Pi agent radio button. Source mode stays local to the tab. Attachment runs omit prior chat turns and history. PNG, JPEG and WebP input is capped at 2 MiB outside the serialized message limit. Images go to local models declaring both tools and vision. Text is capped at 12,000 UTF-8 bytes with page and document labels included. Direct document replies and Smart solve stages require an actual document tool call. These checks establish access, not answer accuracy. The existing document review flow is separate.

Offline fixtures exercise native tool results, digest drift, limits, cancellation, direct and Smart runs, and switching models after an interrupted dependency. The browser endpoint fixture checks the local Python bridge and the real Pi process against a simulated Ollama service. Live model reliability, physical Windows/WebView2 use and npm distribution remain unverified.

### Smart routing CLI

Plain CLI tasks connect directly to local Ollama on loopback and start the installed service when the port is closed. Interactive runs ask the user to choose Smart routing or an eligible model. Scripts select a mode explicitly, and `halo help` lists commands and local models. With `--hosted`, approved cloud recipients can use a provider key from the environment or a hidden, run-only terminal prompt through the hosted relay. Approved project roots continue to use the local HALO relay. The npm package bundles the same CLI and shared router as the Windows CLI ZIP.

The saved-connection CLI pilot is implemented in source and disabled by default. `halo run --saved-connection --model PROVIDER:MODEL --allow-cloud PROVIDER:MODEL "Prompt"` requests one direct text reply after browser approval. Production activation requires [applying the pairing migration and enabling the flag](windows-saved-connection-decision.md#before-any-cli-rollout). A live disposable-account check and the npm release for the pilot are pending.

The [CLI](HALO_CLI.md) uses the existing Workbench router and local relay. A bare `halo run "task"` discovers eligible installed local models. `--model` pins the run, while an interactive Smart run accepts `/model` to change upcoming stages. Offline fixtures compare direct and Smart requests, routing decisions and token accounting. POSIX end-to-end coverage checks root approval and excerpt bounds. Plain tasks use the same runner without a source requirement. Citation validation applies only when a run includes approved excerpts. Windows accepts excerpts through stdin. Live provider quality and physical Windows use require separate verification.

### Smart assignment selection

For a planned adaptive Smart run, a high-effort text assignment may use a different eligible model from the prior assignment. The shared router orders candidates within the existing local and cloud slots using the composed prompt's context/output fit, then available answer-format evidence; ties keep the existing order. Lower-effort assignments preserve the prior price/history ranking. A higher-priced cloud model can move ahead of a cheaper peer for a high-effort assignment, subject to the same explicit recipient, Strict Zero Cost, local-only, token and dollar limits. Completed bounded handoffs are retained for dependent steps. Direct and manually selected models remain pinned; initial planning, assessment and synthesis retain their existing model order.

Workbench routing supplies capability declarations and configured context. Exact recent answer-format evidence is available only when the user enables opt-in learning; it is evidence of response format, not proof of factual quality or tool use. The CLI currently supplies configured local context but no Workbench checked-answer evidence. Prompt-only offline fixtures cover per-assignment switching, output-fit priority, low-effort ordering, dependent handoffs, and enforcement of the dollar cap. A [Workbench browser fixture](../tests/browser_workbench_model_mode.py) also checks opt-in evidence-based model order, retained handoff, and responsive layout at three sizes. These fixtures do not establish live provider behavior.

### Smart continuation

During a planned adaptive Smart run, the shared router can restart the current text stage on another eligible model. It keeps completed dependency handoffs, drops truncated text before validation and records the cause of the switch. The replacement must pass the same recipient, privacy, context, request, token and cost checks. A skipped context check sends no request. Reported usage still counts. Missing cloud usage blocks later cloud calls, even after a rate limit. An OpenRouter throttle stops the run. Direct and manual pins stay fixed.

The adapters recognize Ollama completion reason `length`, OpenAI-compatible finish reason `length`, Gemini `MAX_TOKENS` and Anthropic `max_tokens`. OpenAI and Groq HTTP 400 responses require the exact `context_length_exceeded` code. Supported cloud routes except OpenRouter treat upstream HTTP 429 as a rate or quota limit. Error prose alone cannot establish these signals.

Offline router, CLI, relay and Workbench fixtures exercise these paths. Live provider testing and physical Windows checks remain open. This works within one run, without persistent recovery or replay of Pi or browser actions. The Windows CLI ZIP includes the shared router. The saved-connection pilot remains disabled and npm publication is pending.

### Capability evidence in Workbench

The model picker and Harness readiness view use the shared registry in `web/harness-capabilities.js`. Fresh exact OpenRouter catalogue records can declare tools, image input and structured output. The picker reports routing constraints and effective context limits. A recent matching answer can verify the answer-format contract only. Local version evidence is limited to the digest supplied by the runtime. These labels make no provider calls. Direct and Smart behavior are covered by offline routing and Workbench browser fixtures. Live tool, vision and cross-model qualification remain open.

### Delivery baseline before capability evidence

| Surface | Verified baseline | What still needs checking |
| --- | --- | --- |
| GitHub `main` | [`5a01175`](https://github.com/Adhyan-25/HALO/commit/5a01175b4fc840e4361562c279301551ddc85731) consolidated the historical plans. | Resolve the remote tip before starting work. |
| Windows portable app | [v0.3.98](https://github.com/Adhyan-25/HALO/releases/tag/desktop-v0.3.98) published the EXE, checksum and notices from that SHA. | Physical-device smoke testing is separate. |
| GitHub Pages | [Static preview at `4f17b33`](https://github.com/Adhyan-25/HALO/actions/runs/48741373247). | Web path changes trigger a new preview. |
| Production website | [Vercel deployment at `5a01175`](https://vercel.com/adhyan-25/halo/9QjW49dVhuHuLqp43ndD6KknTxJB) served the production alias. | Resolve the public alias and compare its SHA with each new desktop release. |

### Feature status and evidence

| Scope | Status | Verification and limits |
| --- | --- | --- |
| Workbench chat, model picker, routing and usage | **Implemented** in the release-baseline source. | A pinned model answers directly; Smart routing uses eligible configured models and reports what ran. Its assessment prefers another eligible model priced at least as high as the one that answered (never a cheaper one), within the same allowances, Strict Zero Cost and local-only rules; otherwise the answering model checks itself and the step says "Same model assessment" ([general-workflow test](../tests/general-workflow.test.cjs), mocked models only). Favorites switch the next reply, not an active request, and do not start a new chat. Tests: [model mode](../tests/browser_workbench_model_mode.py), [configured picker](../tests/browser_configured_model_picker.py), [usage report](../tests/browser_usage_report.py). These do not establish live provider performance, charges, or external quotas. |
| Chat history, editing and Incognito | **Implemented**, with fixture proof. | Saved chat pin/rename/delete, active-prompt edit branching and explicit bulk deletion are distinct. [Browser privacy test](../tests/browser_workbench_chat_privacy.py) checks a temporary SQLite database and browser storage. Incognito prevents HALO history, not a cloud provider's retention; deployment permissions are unchanged. |
| Attachments | **Implemented**, with setup and provider bounds. | [Source mode](HALO_SOURCE_ATTACHMENTS.md): up to six TXT/Markdown/searchable PDFs, matching excerpts with citations; no model call or OCR. Files are not required for chat. Single TXT/MD analysis may use an explicitly selected model; image questions require an eligible connected Gemini model and confirmation. [Text/browser tests](../tests/browser_workbench_documents.py) and the [real PDF worker fixture](../tests/browser_workbench_pdf_source.py) use synthetic files. |
| Windows document editing (#109) | **Shipped** in v0.3.90; physical hardware validation open. | One UTF-8 TXT or Markdown attachment, **up to 2 KB**, explicit edit and explicit download of a new copy. No overwrite, chat history, or Windows cloud-model path. Eligible local models use bounded Pi tools; exact Qwen3 4B uses a guided local edit, **not** verified native Pi tool calling. Browser-to-worker [endpoint fixture](../tests/browser_pi_document_endpoint.py) checks the reviewed edit with simulated Ollama. There is no claim that a live model completed the shipped flow. |
| OpenRouter limit guidance (#110) | **Shipped on Windows v0.3.91** and fixture-tested; hosted deployment parity unverified. | Shows a rate-limit notice and wait information if OpenRouter sends a usable value. Existing eligible local choices remain explicit. No automatic retry around the limit, key rotation, paid fallback, or Strict Zero Cost exception. Evidence: [server](../tests/test_openrouter_throttle.py), [hosted adapter](../tests/openrouter-throttle.test.cjs), [browser](../tests/browser_openrouter_throttle.py). |
| General-assistant cleanup (#111) | **Shipped on Windows v0.3.92** and fixture-tested; hosted production parity unverified. | Removed illustrative budget/benchmark marketing and repeated routing copy. The TV simulator opens on demand or by deep link. Real budget/usage and comparison tools remain; compatibility is an optional developer tool. Evidence: [product focus](../tests/browser_product_focus.py), [mobile fold](../tests/browser_mobile_home_fold.py), [TV animation](../tests/browser_console_stream.py), [general-chat entrypoints](../tests/browser_general_assistant_positioning.py); 20 phone/desktop fixture cases. |
| Local model discovery and publisher labels | **Partly implemented**. | Windows Desktop chat recognizes two reviewed Dolphin and Huihui tag and manifest combinations. Unmatched versions keep their ordinary tag. This is separate from starter-model downloads and the read-only inventory. User-entered labels do not change Smart routing; there is no dedicated Incognito model suggestion. See [community model boundaries](HALO_COMMUNITY_MODELS.md) and [inventory tests](../tests/test_local_model_inventory.py). |
| Project editing, Pi adapters and plugins | **Preview / planned**, not a full shipped feature. | [Approved POSIX Project roots](HALO_PROJECTS.md) are read-only. [Pi harness fixtures](../tools/pi-harness/README.md) exercise a bounded tool loop. [Patch replay](HALO_PATCH_REPLAY.md) needs explicit operator approval of an exact diff and stages it only in a separate scratch tree. General Git writes, a named-test sandbox, Windows native folder editing, cross-model tool handoffs, and Codex/Claude Code plugins are not shipped. Planned text assignments may use cross-model handoffs as described above. |
| Hosted accounts and desktop key access | **Partly implemented**, live setup and validation are separate. | Hosted signup, recovery, roles and an encrypted vault have versioned source; the maintainer must verify current deployed configuration and recipient delivery. Windows Credential Manager is separate from the hosted vault. Native account-to-vault authorization and copying saved account keys are not part of this baseline. See [account setup](ACCOUNT_SETUP.md). |

### Start and verify

- Workbench and shared UI: [web/workbench.html](../web/workbench.html), [web/app.js](../web/app.js), [web/general-workflow.js](../web/general-workflow.js). Local server/provider transport: [app.py](../app.py), [providers.py](../providers.py). Hosted relay: [api/relay.mjs](../api/relay.mjs). Check the relevant counterparts before changing an API, provider or privacy boundary.
- Python 3.10+, Node 22, and Git: install locked deps with `npm ci --ignore-scripts`, stage the browser PDF worker with `npm run stage:pdf`, and run `python app.py --port 8765`. Use the optional `RELAY_DATA_DIR` setting and a separate browser profile for isolated fixtures. No provider secrets are needed to start the UI or run synthetic tests. See [README run/build instructions](../README.md#run-or-build-from-source).
- Core QA: from the root run `python -m unittest discover -s tests -p 'test_*.py'` and `node --test tests/*.test.cjs`. For browser suites use `python -m pip install playwright` and `python -m playwright install chromium` in a virtual environment. If a fixture assumes the repository root or a free port, follow its docstring; do not stop a real service for a test.
- Pi tests: `npm ci --prefix tools/pi-harness --ignore-scripts`, then `npm test --prefix tools/pi-harness`. The optional full endpoint test redirects the test sidecar to an ephemeral local fixture port. The production [Windows workflow](../.github/workflows/desktop.yml) packages the Pi runtime; a basic local build and a published release are not interchangeable.
- Start owner-directed work from current `main`, run the affected local/browser checks, and report the tested commit and any limitations. Commit and push focused changes directly to `main`; use a feature branch or PR only when the owner requests one. [CLAUDE.md](../CLAUDE.md) is the Claude Code entrypoint; credentials and a user's Claude sessions are not carried by Git.

### Next actions and owners

1. **Windows tester + maintainer:** On an installed published release, test one small disposable Markdown edit with a supported local model. Verify no overwrite or history, correct model label and an intentional download. Separately check the guided Qwen path and in-app updater. Report platform, version, exact model/tag and result, not file contents.
2. **Maintainer:** Confirm the Windows artifact and Vercel production deployment against their SHAs and independently check the GitHub Pages preview. Verify guest chat, manual free-route rate-limit behavior, and hosted account/signup/recovery only with approved non-personal test data; use [account setup](ACCOUNT_SETUP.md), not copied production credentials.
3. **Owner-directed feature work:** Take one item from the [remaining roadmap](HALO_FEATURE_ROADMAP.md), start from current `main`, and commit/push directly unless the owner asks for a branch or PR. Prioritize safe project permissions and honest direct model support. Keep approval/diff review, incognito persistence, Strict Zero Cost and local-only boundaries intact.

## Historical implementation notes

The older entries below document work as it was tested at the time; they do not describe the current release, live service configuration, or repository rules.
Original plans and design specs are preserved in [one archive](ARCHIVED_IMPLEMENTATION_DESIGNS.md).

## Task 01 — Dynamic model catalogue and free-cloud discovery

### Starting point

- The Workbench already shared one `MODELS` registry across the browser and desktop. It supported primary and fallback selection, search, basic filters, model details, manually entered IDs, provider key onboarding and installed Ollama discovery.
- Python and Vercel already forwarded OpenRouter inference to a fixed provider URL. Their model ID validators rejected OpenRouter's leading-tilde aliases. The registry contained one bundled OpenRouter router entry and did not refresh public metadata.
- The working tree and staged diff were clean before the task. No repository `AGENTS.md` was found.

### Implemented

- The existing picker merges text chat entries from [OpenRouter's public models endpoint](https://openrouter.ai/docs/api/api-reference/models/list-all-models-and-their-properties) into `MODELS` under the OpenRouter provider namespace. Direct providers and manually configured IDs retain their own metadata. Selected or configured discovered IDs survive a refresh that removes their metadata.
- The shared Workbench fetches on picker open and supports manual refresh. The request omits credentials, sends no prompts and uses a six-second timeout. One snapshot in the existing browser storage is fresh for six hours. A failed refresh preserves the last good snapshot and marks it stale. The bundled registry is the first-use offline fallback.
- Model details and comparison show source, refresh time, listing date, availability, token limits, modalities, supported parameters and price units. Search, sort and filters use the same picker for both slots. Compare accepts up to three entries.
- HALO reports zero text token rates separately from verified free text. The latter requires fresh metadata with explicit zero input, output, request and basic cache charges, no nonzero or unrecognized published charges, and no conditional pricing overrides. The [OpenRouter model schema](https://github.com/OpenRouterTeam/docs/blob/main/guides/overview/models.mdx) distinguishes token, request and conditional prices. Actual endpoint and account terms can vary.
- OpenRouter aliases with a leading tilde pass the scoped model ID check in both adapters. Browsing needs no setup. Real use still follows the existing provider key form and retains existing routing and billing estimate behavior.

### Verification

- `node --test tests/*.test.cjs` passed all 42 tests.
- `python -m unittest discover -s tests -p 'test_*.py'` passed all 40 tests. The local model download test intentionally logged its mocked disk-full failure.
- `node --check` passed for `web/model-catalogue.js`, `web/app.js`, `web/task-routing-ui.js` and `api/relay.mjs`. `python -m py_compile app.py providers.py` and `git diff --check` passed.
- A local Edge smoke check using Playwright passed with mocked catalogue data. It covered anonymous browsing, verified-free and zero-rate filters, context sorting, comparison, existing key onboarding, custom selection across reloads, stale cache after a failed refresh and simulator selection. It observed zero inference requests. The page also logged pre-existing console messages for the blocked inline loading script and missing local wordmark.
- A second Edge smoke check cleared the isolated browser profile's saved catalogue, blocked the catalogue request, then ran a General task through the bundled simulator without any extra input. It passed without an inference request.
- `python tools/build_desktop.py` passed in an isolated Windows source copy with the existing desktop virtual environment. It produced a 12.7 MiB `HALO.exe`. The archive contained the catalogue script and Workbench, and the SHA-256 matched the generated manifest. The Edge checks exercised the shared Workbench served from source.

### Boundaries

Only public OpenRouter text chat metadata is discovered. Account limits, uptime, billing terms, direct-provider prices, subscriptions and multimodal execution are outside this task. Catalogue prices do not alter the routing budget. OpenRouter key linking changes are deferred to Task 01A. No billing changes, live inference, deployment, release, migration, commit or push was performed.

## Task 01A — Free Cloud suggestion and OpenRouter onboarding

### Verified starting point

- The working tree already contained uncommitted Task 01 catalogue changes, including the shared picker, anonymous metadata refresh, a verified-free filter, model limits, and a bundled `openrouter/free` entry. The existing modal opened for locked providers. Both relays already supported OpenRouter text inference.
- The generic key form offered plaintext browser persistence and a live completion for connection checks. Neither relay validated a key with OpenRouter metadata or enforced a strict zero-cost policy. Both workflows already tracked per-run cloud attempts and token use. There was no repository `AGENTS.md`.

### Changes

- Free Cloud reuses the provider dialog. Unconnected users can dismiss it with Escape, connect with a masked key, then select Auto Free or a compatible catalogue variant. Existing connections skip the prompt. OpenRouter keys are session-only, and the form distinguishes validated, saved and validation unavailable. The old local-storage key moves to the active session when read.
- Both relays validate against [GET /api/v1/key](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-key), without a completion. They return a status only. A rejected key does not replace the current key. A temporary metadata outage can save an unverified key for the current session. No remaining account-wide free quota is inferred from spend or key metadata.
- Free Cloud selection enables Strict Zero Cost in Settings. The workflows screen out paid candidates, and both relays independently enforce the policy for each request. Auto Free relies on [OpenRouter's free router contract](https://openrouter.ai/openrouter/free). Specific models require canonical `:free` IDs and complete zero pricing in fresh public metadata, including request and cache rates. The relay sends one model with a [zero provider price ceiling](https://openrouter.ai/docs/guides/routing/provider-selection), disables web search and file processing, and rejects caller-supplied add-ons or fallback models. The retired direct run endpoints return users to the shared Workbench router.
- The dialog shows policy checked December 8, 2026, based on [OpenRouter pricing](https://openrouter.ai/pricing), [limits](https://openrouter.ai/docs/api-reference/limits) and the [free-model collection](https://openrouter.ai/collections/free-models). HALO's usage panel distinguishes observed attempts and tokens from provider request quota and account credits.

### Verification

- `node --test tests/*.test.cjs` passed 46 tests. `python -m unittest discover -s tests -p 'test_*.py'` passed 44 tests. The existing Python suite emitted its expected mocked disk-full log.
- `node --check` passed for `web/app.js`, `web/general-workflow.js`, `web/model-catalogue.js` and `api/relay.mjs`. `python -m py_compile app.py providers.py` and `git diff --check` passed.
- Headless Edge smoke checks against the shared Workbench served locally passed with mocked local and hosted runtime metadata. They covered opening Free Cloud, Escape, official link targets, specific model context and output limits, metadata validation, session storage, connected bypass, replacement during validation outage, and disconnect. The passing flows made no inference requests. The native WebView was not exercised separately.
- `python tools/build_desktop.py` passed in a disposable Windows source copy using the existing desktop virtual environment. The 12.8 MiB package matched its SHA-256 manifest, and its bundled Workbench and JavaScript matched the onboarding source assets.

### Scope and limitations

A real account is only needed to use OpenRouter. OAuth/PKCE and HALO sign-in and syncing were left out. Account/desktop credential persistence is deferred to Tasks 14 and 14A. Other providers retain their existing connection behavior outside Strict Zero Cost. Specific free models with incomplete pricing are excluded, so Auto Free can be the only option. No live inference, billing, deployment, release, remote migration, commit or push was performed.

## Task 14 — HALO accounts

### Starting point and scope

- The current tree already supported anonymous Workbench use, local desktop history and provider key connections. It had no HALO auth or account sessions, user schema, or Supabase configuration. The connected Supabase project inventory was empty and Vercel reported no project integrations in its listing. No repository `AGENTS.md` was found. Task 01 and Task 01A changes were present in the working tree.
- The new account page supports registration, typed email verification, password sign-in and reset, a display name, logout, and password-confirmed deletion. Vercel runs the pinned Supabase SDK in its account function. Supabase Auth remains the authority for verified emails, passwords, sessions and rate limits. Cookies are HttpOnly, Secure, SameSite Strict and host-only. Account requests require an exact allowed origin, and profile access uses the verified Supabase identity and row-level security.
- Desktop opens the official account page in the system browser by default. Owners can override or disable the handoff with `HALO_ACCOUNT_ORIGIN`. The guest Workbench remains available without signing in. The Vercel page also supports this guest state. Account sessions, passwords, and server keys stay out of the desktop runtime.
- Added one versioned profile migration, local code templates, a safe environment example and owner setup for the Free plan. Prompt/history sync is off. Provider-key sync and owner admin are handled in Tasks 14A and 14B below.

### Verification

- `npm ci --ignore-scripts --no-audit --no-fund` installed the pinned server SDK and test-only Postgres dependency. `node --test tests/*.test.cjs` passed 56 tests, covering the SDK with mocked upstream calls and actual profile isolation and deletion cascade in disposable Postgres.
- `python -m unittest discover -s tests -p 'test_*.py'` passed 47 tests, including guest account entry, origin checks and the desktop browser handoff. The existing disk failure test logged its expected mocked error.
- `node --check api/account.mjs`, `node --check web/account.js`, `python -m py_compile app.py`, Vercel JSON parsing and `git diff --check` passed. A narrow-viewport Edge smoke check against the local account handler with mocked Supabase passed registration, email verification, secure cookie handling, profile save/reload, logout and the unavailable guest state.
- `python tools/build_desktop.py` passed in a disposable Windows source copy using the existing desktop virtual environment. The 12.8 MiB verification build matched its SHA-256 manifest and contained the account page assets. Server dependencies, environment files and Supabase configuration were absent from the executable archive.

### Pending owner setup

See [ACCOUNT_SETUP.md](ACCOUNT_SETUP.md) for the service comparison, checklist and exact environment settings. On December 8, 2026, a Supabase project named HALO was created in the confirmed organization on the Free plan, region `ap-south-1`. The profile migration was applied and verified in migration history as `20261208152525`; the `halo_profiles` table has RLS enabled and the Supabase security advisor returned no lints. The Vercel HALO project now has `HALO_AUTH_ORIGINS`, `SUPABASE_URL`, and `SUPABASE_PUBLISHABLE_KEY` set for Production only. Values were checked without decrypting the sensitive key.

Custom SMTP, email templates, and the Auth email/redirect/security settings remain pending because Supabase's SMTP requires a mail-provider credential and the available connector cannot manage those Auth settings. Enter mail-provider credentials only through the approved Supabase setup. `SUPABASE_SECRET_KEY` is also not yet configured, so account deletion and the provider vault remain unavailable until the server-only key is added to Vercel. The account and 14A vault code are now deployed at the production domain; live email and hosted account tests remain pending. The local Docker daemon was inactive. Nothing was released, committed or pushed.

## Task 14A — Encrypted provider-key vault

### Verified starting point

- Task 01A had moved browser keys into session storage, but they still persisted beyond the active tab. Windows did not have a protected credential-store adapter. Task 14 accounts existed, but the API deliberately reported provider sync as disabled. The relay accepted temporary browser keys only.
- Supabase project `HALO` was healthy and had only the existing `halo_profiles` table before this task. Vercel Production had the account origin, project URL and publishable key. It did not have a Supabase server secret or vault encryption key.

### Changes

- Browser provider keys now live in a memory-only store. Startup removes legacy local/session storage copies and gives the user a dismissible choice to keep them for the tab, forget them, or save them to Windows Credential Manager. New desktop keys use the current Windows user's Credential Manager. When Windows storage is unavailable, HALO reports that it did not persist the key.
- The new `halo_provider_connections` table stores AES-256-GCM ciphertext, a per-record nonce/authentication tag, version and masked suffix. AAD binds ciphertext to the verified Auth user ID and provider. RLS is enabled; direct grants are revoked from `anon` and `authenticated`; only the server role has table access. The Vercel vault function verifies confirmed Auth identities and returns masked metadata only.
- Signed-in hosted users can explicitly opt in to save, use for the current tab, replace or remove their own account connection. Relay requests resolve that encrypted connection only after verifying the same account's cookie, then send it to the allowlisted upstream provider. No key enters the response. Existing temporary BYOK remains supported. The Windows executable cannot yet use a cloud-saved connection from another device; it uses local Credential Manager or temporary tab memory.
- The key-save labels now say “HALO account” without implying that the Windows executable can pull that vault. Desktop and hosted account connections remain separate until a secure device authorization flow is added.
- The additive vault migration was applied to the healthy Supabase project. A fresh server-only 32-byte keyring and active version were added to Vercel Production. `SUPABASE_SECRET_KEY` and custom SMTP are still missing, so the vault is unavailable and hosted email sign-up cannot yet be verified. No real provider key was added or used.

### Verification

- `node --test tests/*.test.cjs` passed 74 tests. `python -m unittest discover -s tests -p 'test_*.py'` passed 50 tests; output includes the existing expected mocked disk-full log.
- PGlite covers vault table grants, RLS and account deletion cascade. Mocked vault tests cover encryption, user isolation, replace/delete, key rotation, tampering and relay forwarding. No live inference was used.
- `node --check` passed for the account, vault, relay, and admin modules plus their browser scripts and bootstrap CLI. Python compilation, Vercel JSON parsing, and `git diff --check` passed. The Vercel production deployment reached READY; `/`, `/workbench`, and `/api/relay` returned 200 on `halo-ai-gateway.vercel.app`. `/api/vault` returned the expected fail-closed 503 because `SUPABASE_SECRET_KEY` is still absent.
- The vault is deployed but unavailable until the server-only Supabase key is configured. Custom SMTP and live account/vault checks remain pending. Native WebView testing and desktop-to-cloud vault authorization are not implemented.

## Task 14B — Owner admin and safe testing dashboard

### Changes

- Added service-only role and audit tables with no grants to public, anonymous or authenticated roles. First-owner bootstrap is a one-time database routine bound to an existing verified Auth UID; explicit owner revocation is serialized and rejects removal of the last owner. The bootstrap CLI asks for the existing account email and explicit confirmation; it never creates users or passwords and is not a public API route.
- Added a protected admin API, page and navigation. Every API request verifies the Auth session and role table independently of UI state. The page shows aggregate account count, server provider configuration presence, sanitized audit rows and metadata availability. It exposes no emails, passwords, tokens, prompts, raw provider keys or per-user connection data. Mock scenarios never contact providers or run inference.
- The model list is public metadata and subscription data has no HALO-owned store, so both are reported as not editable rather than duplicated. MFA is documented as recommended. Live owner bootstrap requires a verified owner account, SMTP and the server-only key.

### Verification

- `node --test tests/*.test.cjs` passed all 74 tests after both features were implemented; `python -m unittest discover -s tests -p 'test_*.py'` passed all 50 tests. Syntax checks, Python compilation, Vercel JSON parsing, and `git diff --check` passed.
- The admin migration remains local and the admin page/API are not part of the published 14A deployment. No owner account was created or promoted, and no live model request ran. Admin release requires its reviewed migration to be applied and an owner account to be configured.
- The 14A production deployment is live; 14B has not been deployed. No Git commit or push was made.

### Current-turn update

- Reviewed the isolated TV dark-theme branch and confirmed its edits are limited to the home console casing, trim, bezel, LEDs and their theme transitions. The CRT display itself keeps its existing olive palette for legibility.
- Clarified provider-key storage wording in the 14A branch so the hosted account vault is not presented as Windows desktop sync.
- No tests or build checks were run in this turn. Existing verification results above are historical results from the earlier 14A/14B work, not a fresh run after these wording/theme changes.
# HALO model picker cleanup — 2026-12-09

- Confirmed the workbench still included HALO Local/Cloud simulator registry entries and a fake-response path in the shared task engine. The default model slots were populated with those entries, and README/setup copy promised simulator runs.
- Removed HALO simulator entries and the simulated execution path. The model picker is now a compact searchable flat list positioned beside the active selector. A selected real model is checked; unavailable providers continue into their connection flow.
- Runs now require an enabled connected provider or discovered Ollama model. If none is available, the Workbench asks the user to connect one instead of producing a mock answer. Updated homepage, setup guide, README and current routing docs to describe HALO as a gateway.
- Updated focused test expectations to remove simulator-specific behavior. Tests and builds were not run in this task.
- Remaining visual verification: open the Workbench at desktop and mobile widths and check picker anchoring, scrolling and provider-link behavior.

## Roadmap batch: planning, catalogue evidence and local controls

- Added local-only preflight for the **first** workflow call: token range, estimated maximum charge, known context fit, policy exclusions and retry bound. This does not send a request or predict later stage inputs.
- Run `python tools/workflow_benchmark.py` (or `--json`) for ten versioned, fully offline synthetic briefs. Fixture timing and token costs are not provider measurements.
- Added sourced, date-stamped reasoning-effort and subscription/API comparison pages. Unknown per-setting quality, latency, context or quota is not a ranking.
- Added browser-local history of up to eight successful OpenRouter public catalogue observations. An absent model is not a confirmed delisting.
- Replaced invented monthly allocations with a manual budget planner using known prices, currency assumptions, cache rates and local/free capacity.
- Added a manual local-fit calculator that separates dedicated VRAM from shared memory and explains the context/headroom assumption. It does not install models.
- Routing preferences enforce local-only privacy and a per-run cloud-attempt cap, including billed retries. The current Workbench takes text only. Version-aware learning is not an active provider feature until adapters supply verified immutable versions; historical unversioned runs no longer influence routing implicitly.
- Saved-run history displays deduplicated aggregate cloud usage without treating it as provider-wide quota. Task templates insert user-editable drafts and never automatically submit.
- Cross-device vault access, community install onboarding, a separate interactive failure/quota simulator and live email delivery require separate verification/work. This batch does not change hosted account access or SMTP.

### Follow-up: versioned local learning and what-if replay

- Opt-in learning can collect comparable Ollama outcomes only when the installed model's exact name and full digest match immediately before and after an attempt. It does not record prompts, use cloud model aliases as versions, or run extra inference. The digest check brackets the call; Ollama does not attest to a digest atomically in its chat response.
- `python tools/routing_what_if.py --requests 100 --cloud-quota 30 --retries 1` evaluates hypothetical quotas, deterministic failure intervals and permitted retries. It is separate from the live Workbench and makes no network calls.
- The [community model decision note](HALO_COMMUNITY_MODELS.md) and [Windows vault authorization design](windows-saved-connection-decision.md) document the Explore items. They do not enable automatic installation, native account authorization, or key export.

### Harness observations from ordinary Workbench runs

- Compatibility can reuse the latest answer-format result for a configured exact model name in this Workbench tab, for 15 minutes. It never starts inference itself. If a response has no matching model name, or the route is an alias, it stays Not tested.
- Only provider, model name, verdict and timestamp are carried to the compatibility screen. No prompt, response, API key, account state or Project file is transferred.
- One exact-name response is evidence of the JSON format only, not tool use, accuracy, underlying model version, or broad reliability.

### Workbench reasoning effort

- Settings exposes Low, Medium, and High for only the two exact GPT-OSS models on Groq’s [Chat Completions API](https://console.groq.com/docs/api-reference). An override excludes incompatible routes rather than silently downgrading it. Strict Zero Cost and Local Only retain their existing restrictions.
- Default sends no browser override and preserves each transport’s previous behavior: the hosted relay sends Low for GPT-OSS; the local relay leaves it unset.
- Web and local adapter tests inspect mocked provider requests; no live Groq API or physical Windows run was used. Non-Groq effort settings are not implemented.

### Manual format check

The Harness page provides a fixed sample prompt to try outside HALO. Paste its raw reply to check the structured format and expected answer separately in the browser. Nothing is submitted or saved, and manual results do not become provider observations or alter routing. This is a one-question check, not evidence of tool use.

## Workbench image readiness and visual refresh

Local Pi checks Ollama model IDs and digests when an image is attached. Only metadata goes into this check. Smart and pinned image runs require local vision and tools, and the adapter validates the selected model again. A chat-ready count does not imply image support. The setup hint suggests an optional download. HALO never downloads weights or switches to a cloud image provider automatically.

The model picker scrolls independently of its footer. Full capability evidence and version identity remain in the accessible description and hover title. The shared theme covers all HTML entry points. Browser fixtures cover missing vision, immediate submission, and picker footer visibility.

## Minimal Home and Workbench

Home opens with a draft composer. Continue transfers up to 4,000 characters through same-tab session storage. Workbench consumes the draft once and waits for Send. The static Pages preview links to hosted Workbench without a cross-origin draft. The optional routing demo runs offline.

Workbench uses one resizable desktop sidebar and the mobile drawer. The shared theme uses neutral surfaces and removes hover zoom from cards. Preserve the original static SVG, animated ring and reload splash. KaTeX loads from the local asset path on the first mathematical reply. Escaped formula text remains readable if loading fails. The Windows loopback queue accommodates concurrent asset requests at startup.

The original halo renderer, reload animation and Account artwork were restored after 69ffa4f. The hero ring docks over the navigation wordmark when the demo scrolls. The compact footer replaces the previous download poster. Reduced motion uses the static SVG. Browser checks cover changing animation frames, docking, static fallback, keyboard focus, draft transfer, theme, mobile tools placement, Incognito and direct or Smart model selection. The Desktop Update controls were exercised with fixture responses only.

Offline verification covered draft handoff and no automatic submission, demo policies, light/dark appearance, sidebar interactions, responsive layouts, pins, and rich replies. Browser fixtures used synthetic responses and the desktop-shaped loopback server. They do not verify a physical WebView2 install or a live provider.
