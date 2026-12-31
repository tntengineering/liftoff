# Changelog

All notable changes to **LiftOff** (`@tntgrowth/liftoff`) are documented in this file.

## [0.9.0-beta.20] - 2026-12-31 (Public Beta)

### Added
- **Unattended VM Run & Watchdog Once-Per-Release Update Alerts (`src/agent/watchdog.ts`, `src/agent/pipeline.ts`, `src/onboarding/update-checker.ts`):** Headless scheduled runs (`liftoff run`) and `liftoff watchdog` perform a 24h-cached non-blocking release check, log `[UPDATE AVAILABLE]` to `journalctl`/`stderr`, attach `runtimeUpdate` metadata to `WatchdogStatusReport` without degrading operational `healthy` state, and send at most **one deduplicated alert per new release** (`runtime_update_available:<version>`) to configured Slack, Microsoft Teams, or Webhook channels (opt out via `AGENT_UPDATE_ALERTS="false"`).
- **Native SemVer Registry Update Checker Across Python, Go, and Rust Runtimes (`python/liftoff_runtime/cli.py`, `cmd/liftoff/main.go`, `runtimes/rust/src/main.rs`):** Adds zero-dependency SemVer + prerelease comparison (including PEP-440 `0.9.0bX` normalization), shared 6-hour `~/.liftoff/update-check.json` caching, `LIFTOFF_REGISTRY_URL` / `LIFTOFF_UPDATE_CACHE_FILE` / `LIFTOFF_NO_UPDATE_CHECK` parity, interactive TTY banners, `doctor` and headless `run` advisories, and live `liftoff upgrade --check [--vm] [--json]` reporting across all 4 CLI runtimes.

## [0.9.0-beta.19] - 2026-12-31 (Public Beta)

### Fixed & Added
- **Scoped Workspace Storage Socket Bridge (`src/storage/workspace-bridge.ts`, `src/host-runner.ts`, `src/cli-runner/executor.ts`):** Adds `AGENT_WORKSPACE_STORAGE_ACCESS` (`none | read-only | publish | scoped | full`) and `AGENT_WORKSPACE_STORAGE_PREFIXES` so workspace scripts calling `createStorageAdapter(loadConfig())` inside `bwrap` can read and publish allowed object prefixes across GCS, S3, Cloudflare R2, and Local storage via an ephemeral Unix socket proxy without exposing cloud tokens, `/run/liftoff`, or control-plane objects (`multiplayer/trust-stage.json`, `status/trigger.json`, `reauth/sessions/*`), while enforcing `scanForLeakedSecrets()` on every `put`.
- **Opt-In Workspace Ownership on Managed VMs (`AGENT_WORKSPACE_CHOWN`, default `false`):** Restores root-owned `/opt/<slug>/agent/workspace` (`go-w`) by default in `deploy/setup-runner-vm.sh` and `deploy/run-agent-vm.sh` (opening only `.memory` and `.cli-scratch` to user `agent`) so agent runs cannot modify workspace engine scripts that also run under higher-privileged pre-run users unless `AGENT_WORKSPACE_CHOWN="true"` is explicitly enabled.
- **Separated OS Sandbox Write Dirs vs CLI `--add-dir` (`AGENT_CLI_ADD_DIRS` vs `AGENT_SANDBOX_WRITE_DIRS`):** Stops forwarding `AGENT_SANDBOX_WRITE_DIRS` as `--add-dir` so deterministic scripts can write external state folders (such as `/var/lib/<engine>/last-run.json`) without granting the AI CLI's built-in `Edit`/`Write` tools (`acceptEdits`) direct mutation access; adds provider-agnostic `AGENT_CLI_ADD_DIRS` (plus `AGENT_<CLI>_ADD_DIRS`) mapped to `--add-dir` (Claude, GLM, Kimi, Codex, Copilot) and `--include-directories` (Gemini, Qwen).

## [0.9.0-beta.18] - 2026-12-31 (Public Beta)

### Added & Fixed
- **Composable Agnostic Workflow Engine (`AGENT_MODE="workflow"`, `liftoff workflow`, MCP `liftoff_workflow`):** Build custom multi-step pipelines in `agent/workflow.json` using 5 universal primitives (`collect`, `script`, `http`, `agent` with `forEach` concurrency and `isolation: "shared" | "temp-dir" | "git-worktree"`, `gate`, and `emit`) backed by SQLite `step_cache` idempotency and Trust Dial approvals.
- **Generic Row-Diff Table Connectors (`src/agent/table-rows.ts`, `src/agent/google-sheets.ts`):** Arbitrary-column SHA-256 per-row delta tracking across Google Sheets, Airtable, Microsoft Excel 365, Notion Databases, Smartsheet, CSV/TSV, and JSON row feeds so only added or updated rows trigger downstream steps.
- **Multi-Surface Update Notifier & `liftoff upgrade` (`src/onboarding/update-checker.ts`, MCP `liftoff_check_update`):** Cached 6-hour SemVer release checks surfaced in MCP responses (`updateAdvisory` so Claude, ChatGPT, Codex, and Gemini notify users automatically), interactive CLI TTY banners, `/api/status`, and weekly digests, plus `liftoff upgrade [--check] [--vm] [--dry-run]` across Node, Python, Go, and Rust.
- **VM Runner & Quota Failover Hardening (`src/cli-runner/executor.ts`, `src/cli-runner/failover.ts`, `src/storage/gcs.ts`, `src/agent/pipeline.ts`, `deploy/setup-runner-vm.sh`):**
  - `AGENT_CLI_KEEP_ENV` selectively preserves workspace script connector tokens (such as `CLICKUP_API_TOKEN`) while keeping metered AI billing keys and LiftOff vault/signing keys stripped.
  - `liftoff-block-metadata` allows UDP/TCP port `53` DNS ahead of the `169.254.169.254` `REJECT` rule so GCE internal DNS works for UID `agent`, and `GcsStorageAdapter` re-reads `GOOGLE_OAUTH_ACCESS_TOKEN_FILE` on every call.
  - `AGENT_WORKSPACE_PROMPT` and `AGENT_WORKSPACE_PROMPT_FILE` customize workspace prompts, and pure `workspace` runs with zero items no longer inject `"Evaluated Items (0)"`.
  - Usage-limit exits printed to `stdout` (including `"is_error": true` JSON envelopes and `"You've hit your individual spend limit ... your 5-hour limit resets"` phrasings) are extracted into `CliExecutionError` and recognized by `isFailoverEligibleError` for automatic multi-account failover and `CONTINUATION.md` checkpointing.

## [0.9.0-beta.17] - 2026-12-31 (Public Beta)

### Fixed & Added
- **Managed VM Workspace Permissions & Read-Only Fallback (`deploy/run-agent-vm.sh`, `deploy/setup-runner-vm.sh`, `src/agent/memory.ts`, `src/agent/pipeline.ts`, `src/cli-runner/executor.ts`):** Pre-creates `<workspace>/.memory` and `<workspace>/.cli-scratch` owned by `agent` inside root-owned `/opt/<slug>` (and chowns `<workspace>` when `AGENT_SANDBOX=workspace-write`), skips `.memory` writes when `AGENT_MEMORY_ENABLED=false`, and falls back to `AGENT_DATA_DIR` or `/tmp` instead of failing with `EACCES`.
- **Multi-Hour Workspace Timeout (`AGENT_WORKSPACE_TIMEOUT_MS`):** Adds configurable workspace execution timeout (`ms`, `4h`, `90m`, or `0` for unlimited) wired through `pipeline.ts`, `code-task.ts`, `team.ts`, and `executor.ts`, and scales `systemd` `TimeoutStartSec` on `<slug>-run.service`.
- **Provider-Agnostic CLI Settings, Permissions & Extra Flags (`AGENT_CLI_SETTINGS_FILE`, `AGENT_APPROVAL_MODE`, `AGENT_ALLOWED_TOOLS`, `AGENT_CLI_EXTRA_ARGS`):** Maps settings files/directories, multi-CLI JSON envelopes, headless shell/tool permissions (`read-only`, `auto-edit`, `full-auto`), tool allow-lists, and extra CLI flags natively across Claude (`--settings`), Gemini (`GEMINI_CLI_SYSTEM_SETTINGS_PATH`), OpenAI Codex (`$CODEX_HOME/config.toml` + `auth.json` preservation), GitHub Copilot (`--config-dir`, `--additional-mcp-config`, `--allow-tool`), OpenCode (`OPENCODE_CONFIG`), Grok (`$GROK_HOME/settings.json`), Muse, Qwen (`QWEN_CODE_SYSTEM_SETTINGS_PATH`), Hermes (`HERMES_CONFIG`), Kiro, Droid, Pi, Prime, and Antigravity, with `bwrap` read-only mounts and full `liftoff set-agent` parity across Node, Python, Go, and Rust (`AGENT_CLAUDE_SETTINGS_FILE` preserved as a compatible alias/override).
- **Bubblewrap (`bwrap`) DNS Resolution (`src/security/os-sandbox.ts`):** Binds `/run/systemd/resolve` (and `/run/...` symlink targets of `/etc/resolv.conf`) read-only after `--tmpfs /run` so VM DNS lookups do not fail with `EAI_AGAIN`.
- **External Sandbox Write Directories (`AGENT_SANDBOX_WRITE_DIRS`):** Allows binding dedicated host data paths (such as `/var/lib/<engine>`) read-write inside `bwrap` and OpenShell while rejecting unsafe root, system, or credential paths.
- **Environment Passthrough from `/etc/default/<slug>` (`deploy/run-agent-vm.sh`, `deploy/setup-runner-vm.sh`):** Forwards all non-root environment variables from `/etc/default/<slug>` across `sudo -u agent` and preserves custom keys on VM re-provision without requiring `secrets.env`.

## [0.9.0-beta.7] - 2026-12-21 (Public Beta)

### Changed
- **CRO & Anti-Slop Copy Overhaul (`website/src/pages/index.astro`, Starlight Docs, `README.md`, `llms*.txt`):** Cut dense acronym spec-dumping, cross-section repetition, and AI meta-jargon (`in plain English`, `AI harness`, `stitch`) across all 13 landing-page bands and all 21 documentation guides so every section leads with a clear problem-to-solution angle.
- **Vendored `dmmulroy/anti-slop` Oxlint Gate (`tools/oxlint/anti-slop/`, `oxlint.config.ts`, `.github/workflows/ci.yml`):** Vendored `dmmulroy/anti-slop` (`63dbb09f73438e550a6991dc6d778f979ffbf183`) alongside `miqdadbadjuber/anti-slop` (`v4.1.1`) and gated CI with `npm run lint:anti-slop` while maintaining `0` runtime npm dependencies.

## [0.9.0-beta.6] - 2026-12-21 (Public Beta)

### Added
- **Unified Claude & OpenAI Codex Plugin + Managed Team Guardrails (`liftoff plugin`, `liftoff guard enroll`):** Install LiftOff inside Claude Code (`/plugin marketplace add tntengineering/liftoff` + `/plugin install cloud-agent@liftoff`), OpenAI Codex, and Claude Desktop (`liftoff plugin install`) with real-time `PreToolUse` blast-radius hooks and SHA-256 + SHA-384/SHA3-256 session saves.
- **All 3 Operator Guardrail Waves (`liftoff staging`, `liftoff outbox`, `liftoff trust`, `liftoff share-link`):**
  - **Wave 1:** Platform-agnostic Draft-First CMS Staging Twins (`wordpress`, `webflow`, `shopify`, `hubspot-cms`, `ghost`, `contentful`, `strapi`, `cms-rest`) with visual `GET /actions/:id/preview` diffs, Vault-scoped 1-click Undo, and Spreadsheet Formula-Lock (`'<Tab Name> (Draft Preview)'`, protecting `=SUMIFS` / `=XLOOKUP` cells).
  - **Wave 2:** External Client Outbox Quarantine (`ORG_INTERNAL_DOMAINS` + confidential-term scanner across Gmail, Outlook, Slack Connect, Teams, and HubSpot) and a 3-Stage Trust Graduation Dial (`shadow -> approval -> autopilot`) in `/team`.
  - **Wave 3:** Two-way chat and email reply router (`run_now`, `pause_schedule`, `resume_schedule`, `ask_status`, and `Fwd:` email intake), Watched Folder & Google Drive REST v3 connectors (`watched-folder`, `gdrive-folder`), and Client-Safe Scoped Share Links (`GET /share/:token`).
- **Post-Quantum & CNSA 2.0 Cryptography (`liftoff pqc`, MCP `liftoff_pqc`):** Zero-dependency OpenSSL 3.5+ NIST FIPS 203 (`ML-KEM-768 + X25519 + HKDF-SHA-512`) hybrid key encapsulation, NIST FIPS 204 (`ML-DSA-65 + Ed25519`) hybrid dual signatures, and `SHA-256 + SHA-384 + SHA3-256` dual audit digests (`src/security/pqc.ts`).
- **Setup Recommender & Missing-Connector Requests (`liftoff recommend`, `liftoff request-connector`, MCP `liftoff_recommend_stack`):** Recommend connectors, schedules, `$0.00/mo` VM tiers, and guardrails from a workflow description (in CLI, Claude/Codex, HTTP `/api/recommend`, or the landing page), with immediate `http-json`/`webhook` bridges and 1-click missing-connector requests.
- **Starlight Docs Overhaul + "Ask AI & Agent Context" Experience:** Rewrote `security.md` and audited all 21 documentation guides with copy-paste chat prompts and CLI examples, paired with an interactive `Ask AI` search/provider modal (`PageTitle.astro`), `/liftoff/docs-ai-index.json` (`liftoff.docs-ai-index.v1`), and clean raw Markdown mirrors at `/liftoff/md/<slug>.md`.

## [0.9.0-beta.1] - 2026-12-20 (Public Beta)

### Added
- **Zero-Dependency Agent Observability (`liftoff telemetry`):** Native OTLP HTTP/JSON trace exporter (`src/agent/observability.ts`) with presets for Langfuse, Arize Phoenix, Helicone, PostHog LLM Analytics, and OpenTelemetry Collector, linking human `Approve`, `Dismiss`, and `Undo` feedback scores back to deterministic W3C `traceId` runs.
- **Inbound Context Slimmer & SQLite FTS5 Scoped Memory (`liftoff context-slim`):** Deterministic boilerplate/tracking-URL/signature stripper (`src/agent/context-slimmer.ts`) paired with SQLite FTS5 BM25 + recency-decay rule and fact retrieval (`src/agent/memory.ts`).
- **Auto-Captured Golden Regression Suite (`liftoff eval`):** Automatically records regression test cases in SQLite `eval_cases` whenever operators dismiss a staged action, undo an executed action, or override item triage (`src/agent/golden-eval.ts`).
- **Cloud Warehouse & Product Analytics Connectors:** Read-only presets and cost-cap guardrails (`maximumBytesBilled`, query timeouts) for Google BigQuery, Snowflake, Databricks SQL, ClickHouse, dbt Cloud/Core, and PostHog (`src/agent/connectors.ts`).
- **Zero-`.env` Cloud Secret Vault (`liftoff vault`):** Authenticated AES-256-GCM encrypted vault (`agent/secrets.vault.enc`) backed by macOS Keychain / Linux Secret Service and `stdin`-only sync across 12 cloud targets (`gcp`, `aws`, `cloudflare`, `azure`, `digitalocean`, `linode`, `hetzner`, `fly`, `render`, `railway`, `ssh`, `docker`).
- **Third-Party Skill Security Scanner (`liftoff skills`):** Static security scanner for `SKILL.md` repositories blocking prompt-injection directives, shell pipes, and secret exfiltration before installation.
- **Web AI Remote `/mcp` & OpenAPI 3.1 Team Brain:** Authenticated Streamable HTTP `/mcp` (34 tools) and `/openapi.json` endpoints compatible with `claude.ai`, ChatGPT Custom Actions, Grok, Meta Muse, Microsoft Copilot, GitHub Copilot, and Google Antigravity, plus `liftoff autopilot` local OAuth proxy and `liftoff brain migrate` Git playbook splitter.
- **4-Runtime Standalone CLI Parity:** Native zero-dependency CLIs across Node.js (`>= 22.13`), Python (`>= 3.10`), Go (`>= 1.22`), and pure-`std` Rust, plus friendly Node `< 22.13` preflight detection in `bin/liftoff.mjs`.
- **Automated Release & Provenance Pipeline:** GitHub Actions release workflow (`.github/workflows/release.yml`) supporting npm OIDC `--provenance` Trusted Publishing and prebuilt Linux/macOS Go & Rust binaries.

## [0.4.0] - 2026-12-18

### Added
- Initial public npm package under `@tntgrowth/liftoff` with multi-cloud provisioning (`gcp`, `aws`, `azure`, `cloudflare`, `digitalocean`, `hetzner`, `linode`, `fly`, `ssh`, `docker`), 11 starter recipes, computer-use headless browser guardrails, System-1 specialty judges, and 12 persistence backends.
