# Changelog

All notable changes to **LiftOff** (`@tntgrowth/liftoff`) are documented in this file.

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
