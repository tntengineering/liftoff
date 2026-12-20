---
title: Overview
description: Open-source Node.js, Python, Go, and Rust runtime, 12-backend persistent and vector memory, and 20-tool MCP server for 24/7 cloud AI agents.
---

<div class="liftoff-themed-diagram">
  <img class="diagram-light" src="/liftoff/assets/banner.svg" alt="LiftOff architecture blueprint" width="1200" height="420" />
  <img class="diagram-dark" src="/liftoff/assets/banner-dark.svg" alt="LiftOff architecture blueprint" width="1200" height="420" />
</div>

**LiftOff** (`@tntgrowth/liftoff`) is an open-source multi-runtime platform (`Node.js`, `Python`, `Go`, and `Rust`), 20-tool MCP server, and skill kit for running AI agents 24/7 on flat-rate subscriptions (**Claude**, **OpenAI Codex**, **Google Gemini**, **xAI Grok**, **Meta Muse**) or open-weight models (**Ollama**, **Llama**, **Qwen**, **DeepSeek**, **vLLM**, **OpenCode**), paired with optional ~100ms System-1 Specialty Judges (**Google Gemini Decision 2**, **TypeSafe Jev**, **ShieldGemma**, **Llama Guard**), `$0.00` per-token API bills, and zero cloud lock-in.

## Why teams use LiftOff instead of cloud chat sessions

Cloud coding sessions (Codex Cloud, Claude Code on the web) and scheduled chat prompts execute one-off, single-user tasks inside temporary containers. LiftOff provides persistent infrastructure when a team needs an unattended workflow:

| Capability | Chat scheduled tasks & Artifacts | Local laptop cron | LiftOff |
|---|---|---|---|
| **Runs while your laptop is closed** | Consumer chat sandbox only | Stops when laptop sleeps or drops Wi-Fi | Runs 24/7 on a `$0` to `$7/mo` cloud host across 10 clouds |
| **Private APIs, SQL & MCPs** | Consumer connectors only | `.env` files on one machine | Scripts, read-only SQL pollers, OAuth & MCPs with keys in RAM `tmpfs` |
| **Persistent & vector memory** | `window.storage` trapped in browser UI | Local files on one disk | Built-in SQLite + 11 optional backends (`R2`, `GCS`, `Postgres`, `Turso`, `MySQL`, `Cosmos DB`, `MongoDB`, `DynamoDB`, `Redis`, `Qdrant`, `Mem0`) + SHA-256 `step_cache` |
| **Token & quota efficiency** | Verbose prose burns usage windows fast | Hard-stops on first `429` limit | Caveman token-saver (`-30%` to `-75%` output tokens) + 2 to 4+ seat failover |
| **Human correction loop** | Edits forgotten in tomorrow's thread | Static prompts unless hand-edited | Two-way Slack/Teams/Email replies + override learning (`propose` or `autonomous`) |
| **Shared team workspace** | Edits fork disconnected personal copies | Localhost only | Google Sign-In / Cloudflare Access UI with Editor & Viewer roles |
| **Models, Judges & Bot bridges** | Locked to one login and one vendor | Manual setup per tool | Claude, Codex, Gemini, Grok, Muse, Ollama + `Gemini Decision 2` / `Jev` judges + `Claude Duet` & `OpenAI Dots` bridges |

## Core architecture

1. **Four zero-dependency native runtimes (`Node.js`, `Python`, `Go`, `Rust`):** Every runtime ships with zero third-party runtime packages and shares the same `agent.config.env`, `.secrets.env`, `agent/connectors.json`, and SQLite schema:
   - **Node.js (`>= 22.13`, `@tntgrowth/liftoff`):** Built strictly on standard modules (`node:sqlite`, `node:http`, `node:crypto`, `node:child_process`, `fetch`) and runnable via `npx --yes @tntgrowth/liftoff`.
   - **Python (`>= 3.10`, zero PyPI dependencies):** Uses Python's standard `sqlite3`, `urllib.request`, `subprocess`, and `hashlib` (`uvx --from git+https://github.com/tntengineering/liftoff liftoff`).
   - **Go (`>= 1.22`, zero external Go modules):** Compiles to a single static binary (`go install github.com/tntengineering/liftoff/cmd/liftoff@latest`) using `net/http`, `crypto/sha256`, and `os/exec` for low-memory `1 GB` VMs.
   - **Rust (pure `std`, zero external crates):** Compiles with zero Cargo registry crates (`cargo install --git https://github.com/tntengineering/liftoff`) for minimal binary footprint and native SSRF/secret guards.
2. **Subscription-safe execution & Caveman token-saver:** `buildSubscriptionSafeEnv` (enforced across all four runtimes) strips `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_GENAI_USE_VERTEXAI`, `XAI_API_KEY`, and `META_API_KEY` before spawning child CLIs unless `ALLOW_API_KEY_BILLING=true`. Enabling `AGENT_TOKEN_SAVER` (`lite`, `caveman`, or `ultra`) trims internal reasoning tokens by 30% to 75% while keeping JSON schemas and client alerts intact.
3. **Cross-CLI teams, Specialty Judges & Bot bridges:** `/teamwork` and `AGENT_MODE=team` orchestrate `Orchestrator -> Specialists -> QA Reviewer` across Claude, Gemini, Codex, Grok, Muse, and Ollama. `liftoff judge` attaches ~100ms System-1 decision or safety judges (`gemini-decision-2`, `jev`, `shieldgemma:2b`, `llama-guard3:1b`, `qwen2.5-vl:3b`) with calibrated confidence thresholds, while `liftoff connect claude-duet` and `liftoff connect dots` expose shared SQLite state and staged approvals to **Claude Duet** and **OpenAI Dots**.
4. **Deterministic SHA-256 caching & 12-backend persistence:** Unchanged items and unchanged `RUBRIC.md` criteria reuse validated outputs from SQLite's `step_cache`. Runs persist locally in SQLite (`WAL` mode, no forced 90-day cutoff) and can mirror upfront or after the fact into `Cloudflare R2`, `Google Cloud Storage`, `PostgreSQL`, `Turso`, `MySQL`, `Azure Cosmos DB`, `MongoDB`, `AWS DynamoDB`, `Redis`, `Qdrant`, or `Mem0` behind a `$0.00/mo` free-tier billing failsafe.
5. **Stateless reader + single writer & 12-layer security:** The cloud runner writes compacted `agent.db` snapshots under `flock` with optimistic concurrency (`ifVersionMatch`), RAM-only `tmpfs` secret mounts, prompt-injection canary tags, `169.254.169.254` SSRF blocking, outbound secret scanning (`HOLD.md`), and a 1-command `liftoff lockdown` kill-switch. Meanwhile, the optional UI server and 20-tool stdio MCP server (`liftoff mcp`) read snapshots statelessly and append operator edits to object storage.
6. **Shareable `.liftoff.json` blueprints & daily safeguards:** Import or export secret-scrubbed, SHA-256-verified multi-agent desks (`liftoff blueprint`), migrate cloud hosts with AES-256-GCM state encryption (`liftoff migrate-host`), renew logins via single-use 15m HMAC links (`liftoff auth-link`), undo executed actions in one Slack reply (`Undo act-204`), backtest rules across 7 days of SQLite history (`liftoff replay`), pre-filter 15s event wakeups at `$0` prompt cost (`liftoff wakeup` & `liftoff quiet-hours`), and audit weekly signal quality (`liftoff roi --days 7`).

## Next steps

- [Quickstart & onboarding](/liftoff/getting-started/)
- [Blueprints & daily controls](/liftoff/blueprints-and-day2-ops/)
- [Subscriptions & multi-account failover](/liftoff/subscriptions-and-failover/)
- [Team multiplayer & playbook](/liftoff/multiplayer/)
- [Local AI MCP bridge](/liftoff/local-mcp/)
- [Connectors, SQL & Artifacts](/liftoff/connectors-and-artifacts/)
