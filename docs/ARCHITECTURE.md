# Technical Architecture

This document details how **LiftOff** (`@tntgrowth/liftoff`) executes headless subscription and open-weight CLIs across four zero-dependency runtimes (`Node.js`, `Python`, `Go`, `Rust`), prevents surprise per-token API billing, pairs generative agents with ~100ms System-1 Specialty Judges, caches unchanged evaluations in embedded SQLite, and synchronizes state across 12 persistence and vector memory backends.

---

## 1. Four Zero-Dependency Native Runtimes

All four runtimes share the same `agent.config.env`, `.secrets.env`, `agent/connectors.json`, and SQLite schema with zero third-party runtime packages:

- **Node.js (`>= 22.13.0` / Node 24 LTS):** Uses standard built-ins (`node:sqlite`, `node:http`, `node:crypto`, `node:child_process`, `node:util`, `fetch`). Powers the full pipeline, `/setup` Studio, multiplayer UI, and 20-tool stdio MCP server (`npx --yes @tntgrowth/liftoff`).
- **Python (`>= 3.10`, zero PyPI packages):** Implemented in [`python/liftoff_runtime/cli.py`](../python/liftoff_runtime/cli.py) on standard `sqlite3`, `urllib.request`, `subprocess`, and `hashlib`.
- **Go (`>= 1.22`, zero external Go modules):** Implemented in [`cmd/liftoff/main.go`](../cmd/liftoff/main.go), compiling to a single static binary for low-RAM `1 GB` cloud VMs (`e2-micro`, `Standard_B1s`, `micro_3_0`).
- **Rust (pure `std`, zero external crates):** Implemented in [`runtimes/rust/src/main.rs`](../runtimes/rust/src/main.rs) with zero Cargo registry dependencies, native SSRF metadata blocking, and secret scrubbing.

---

## 2. Subscription-Only CLI Execution, Specialty Judges & Prompt-Injection Defense

Implemented in [`src/cli-runner/executor.ts`](../src/cli-runner/executor.ts), [`src/agent/specialty-judges.ts`](../src/agent/specialty-judges.ts), and [`src/cli-runner/steps.ts`](../src/cli-runner/steps.ts):

1. **API-Key Isolation (`buildSubscriptionSafeEnv`):**
   - Automatically strips `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_GENAI_USE_VERTEXAI`, `XAI_API_KEY`, and `META_API_KEY` from child CLI environments across Node, Python, Go, and Rust unless `ALLOW_API_KEY_BILLING=true` is set.
2. **Supported Engines & Bot Bridges:**
   - Native CLI runners for **Claude Code** (`claude`), **OpenAI Codex** (`codex`), **Google Gemini** (`gemini`), **xAI Grok Build** (`grok`), **Meta Muse Code** (`muse`), **Ollama** (`ollama`), **OpenAI-compatible vLLM/LM Studio** (`openai-compat`), and **OpenCode** (`opencode`), plus MCP/webhook bridges for **Claude Duet** (`claude-duet`) and **OpenAI Dots** (`dots`).
3. **System-1 Specialty Judges (`liftoff judge`):**
   - Pairs generative agents with ~100ms calibrated decision and safety judges (`gemini-decision-2`, `jev`, `shieldgemma:2b`, `llama-guard3:1b`, `bge-reranker`, `qwen2.5-vl:3b`) that output typed verdicts and probability distributions with zero prose tokens.
4. **Read-Only Sandboxing & Targeted Single Retry:**
   - Structured steps run in `read-only` sandboxes with strict JSON Schema validation (`ITEM_EVALUATION_SCHEMA`) and `[ev-...]` citation checks, triggering a single targeted retry on failed items.

---

## 3. Canonical SHA-256 Step Caching & Caveman Token-Saver

- Before invoking any model CLI, `runStructuredBatchStep` computes a deterministic SHA-256 digest of `canonicalJson({ step, rubricHash, schemaHash, data })` and reuses validated hits from SQLite's `step_cache`.
- Optional `AGENT_TOKEN_SAVER` (`lite`, `caveman`, `ultra` in [`src/agent/token-saver.ts`](../src/agent/token-saver.ts)) cuts verbose internal reasoning tokens by 30% to 75% to stretch subscription usage windows 3x to 4x longer.

---

## 4. Single-Writer SQLite + 12-Backend Persistence Model

Implemented in [`src/storage/db.ts`](../src/storage/db.ts), [`src/storage/persistence.ts`](../src/storage/persistence.ts), and [`src/server/serve.ts`](../src/server/serve.ts):

- **Runner VM (Single Writer under `flock`):**
  1. Checks remote `db/agent.db` version (`generation` on GCS, `ETag` on S3/R2) and downloads only when changed.
  2. Pulls and idempotently merges all append-only `annotations/*.json` objects (`INSERT ... ON CONFLICT(id) DO NOTHING`).
  3. Runs the pipeline in SQLite WAL mode, evaluates **Publication & Secret Gates** (`scanForSecrets` + HTML secret scan + 512 KB report bound), and writes `HOLD.md` without publishing if any gate fails.
  4. Compacts a clean single-file snapshot via `VACUUM INTO`, uploads `db/agent.db` with `ifVersionMatch` optimistic concurrency (`HTTP 412` protection), writes a point-in-time archive at `db/backups/agent-<runId>.db`, and optionally mirrors into `Cloudflare R2`, `Google Cloud Storage`, `PostgreSQL`, `Turso`, `MySQL`, `Azure Cosmos DB`, `MongoDB`, `AWS DynamoDB`, `Redis`, `Qdrant`, or `Mem0` with `$0.00/mo` free-tier spend guards.
- **Optional UI & MCP Servers (Stateless Readers + Append-Only Event Writers):**
  - Poll `statObject("db/agent.db")` at most once per 60 seconds (or immediately on `?refresh=1`) and open read-only SQLite connections per request.
  - Operator actions (`POST /annotations`, `POST /trigger`, and two-way Slack/Teams/Email replies) write append-only JSON objects to object storage, guaranteeing zero lost edits even if the VM runner is mid-execution.
