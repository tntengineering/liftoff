---
title: Overview
description: Open-source Node.js runtime, SQLite memory, and MCP server for 24/7 cloud AI agents on flat-rate subscriptions or open-weight models.
---

<div class="liftoff-themed-diagram">
  <img class="diagram-light" src="/liftoff/assets/banner.svg" alt="LiftOff architecture blueprint" width="1200" height="420" />
  <img class="diagram-dark" src="/liftoff/assets/banner-dark.svg" alt="LiftOff architecture blueprint" width="1200" height="420" />
</div>

**LiftOff** is an open-source runtime, MCP server, and skill kit for running AI agents 24/7 on flat-rate subscriptions (**Claude**, **ChatGPT Codex**, **Google Gemini**) or open-weight models (**Ollama**, **Llama**, **Qwen**, **DeepSeek**, **vLLM**, **OpenCode**), with `$0.00` per-token API bills and zero cloud lock-in.

## Why teams use LiftOff instead of cloud chat sessions

Cloud coding sessions (Codex Cloud, Claude Code on the web) and scheduled chat prompts execute one-off, single-user tasks inside temporary containers. LiftOff provides persistent infrastructure when a team needs an unattended workflow:

| Capability | Chat scheduled tasks & Artifacts | Local laptop cron | LiftOff |
|---|---|---|---|
| **Runs while your laptop is closed** | Consumer chat sandbox only | Stops when laptop sleeps or drops Wi-Fi | Runs 24/7 on a `$0` to `$7/mo` cloud host |
| **Private APIs, SQL & MCPs** | Consumer connectors only | `.env` files on one machine | Scripts, read-only SQL pollers & MCPs with keys in RAM `tmpfs` |
| **Persistent memory & DB choice** | `window.storage` trapped in browser UI | Local files on one disk | Persistent `node:sqlite` + optional Postgres / Turso / MySQL sync + SHA-256 `step_cache` |
| **Human correction loop** | Edits forgotten in tomorrow's thread | Static prompts unless hand-edited | Override learning (`propose` approval or `autonomous` mode) |
| **Crash & quota recovery** | Restarts from scratch | Sleep kills the run | Mid-run SQLite checkpoints + 2 to 4+ account bounce-back |
| **Shared team workspace** | Edits fork disconnected personal copies | Localhost only | Google Sign-In / Cloudflare Access UI with Editor & Viewer roles |
| **Model portability** | Locked to one login and one vendor | Manual setup per tool | Claude, Codex, Gemini, Ollama, vLLM, OpenCode |

## Core architecture

1. **Zero runtime npm dependencies:** Built strictly on Node.js `>= 22.13` standard modules (`node:sqlite`, `node:http`, `node:crypto`, `node:child_process`, `fetch`).
2. **Subscription-safe execution:** `buildSubscriptionSafeEnv` strips `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, and `GOOGLE_GENAI_USE_VERTEXAI` before spawning child CLIs unless `ALLOW_API_KEY_BILLING=true`.
3. **Deterministic SHA-256 caching:** Unchanged items and unchanged `RUBRIC.md` criteria reuse validated outputs from SQLite's `step_cache`.
4. **Stateless reader + single writer:** The cloud runner writes compacted `agent.db` snapshots under `flock` with optimistic concurrency (`ifVersionMatch`), while the optional UI server reads snapshots statelessly and appends operator edits to object storage.

## Next steps

- [Quickstart & onboarding](/liftoff/getting-started/)
- [Subscriptions & multi-account failover](/liftoff/subscriptions-and-failover/)
- [Team multiplayer & playbook](/liftoff/multiplayer/)
- [Local AI MCP bridge](/liftoff/local-mcp/)
- [Connectors, SQL & Artifacts](/liftoff/connectors-and-artifacts/)
