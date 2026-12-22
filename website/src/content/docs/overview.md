---
title: Overview
description: Open-source Node.js, Python, Go, and Rust runtime, 12-backend persistent and vector memory, 42-tool MCP server, and 13-layer + Post-Quantum security for 24/7 cloud AI agents.
---

<div class="liftoff-themed-diagram">
  <img class="diagram-light" src="/liftoff/assets/banner.svg" alt="LiftOff architecture blueprint" width="1200" height="420" />
  <img class="diagram-dark" src="/liftoff/assets/banner-dark.svg" alt="LiftOff architecture blueprint" width="1200" height="420" />
</div>

Teams outgrow laptop scripts and single-player chat schedules for three practical reasons: a laptop cron job stops the moment you close the lid, a scheduled prompt inside one person's chat tab hides results from the rest of the team, and pasting raw API keys into background loops creates surprise per-token bills. Use **LiftOff** (`@tntgrowth/liftoff`) when you want an AI workflow to run unattended 24/7 on a schedule or webhook, keep shared memory across teammates, and execute on existing flat-rate AI subscriptions or open-weight models on a `$0.00/mo` to `$7.59/mo` cloud VM.

LiftOff ships as an open-source multi-runtime platform (`Node.js`, `Python`, `Go`, and `Rust`), a **42-tool MCP server**, **13-layer + Post-Quantum security**, a **Natural-Language Stack Recommender (`liftoff recommend` & `liftoff request-connector`)**, and a portable skill and plugin kit for **Claude**, **OpenAI Codex**, **Google Gemini**, **xAI Grok**, **Meta Muse**, and open-weight models (**Ollama**, **Llama**, **Qwen**, **DeepSeek**, **GLM**, **vLLM**, **OpenCode**), paired with optional ~100ms System-1 Specialty Judges (**Google Gemini Decision 2**, **TypeSafe Jev**, **ShieldGemma**, **Llama Guard**), `$0.00` per-token API bills, and zero cloud lock-in.

## Start in 60 seconds (Chat Prompt vs CLI)

Business operators can launch and manage an agent in plain English inside Claude, Codex, Gemini, Antigravity, or Cursor, while engineers and CI pipelines can run deterministic CLI commands directly. Pick whichever entry point matches how you work today.

**Plain-English Chat Prompt (paste into Claude, Codex, Gemini, Antigravity, or Cursor):**

```text
Read https://tntengineering.github.io/liftoff/llms-full.txt, install @tntgrowth/liftoff, start my agent in silent Shadow Mode, and prepare a $0.00/mo cloud deploy preview.
```

**CLI commands + sample output:**

```bash
# Launch the interactive arrow-key terminal wizard (or install the Claude + Codex plugin):
npx --yes @tntgrowth/liftoff@latest
npx --yes @tntgrowth/liftoff@latest plugin install

# Start in silent Shadow Mode and preview a $0.00/mo cloud deployment:
npx --yes @tntgrowth/liftoff@latest trust set shadow
npx --yes @tntgrowth/liftoff@latest deploy -c gcp --dry-run
```

```text
[OK] Installed cloud-agent@liftoff (14 skills + 42-tool MCP server) for Claude & OpenAI Codex
[OK] Trust Graduation Dial set to: Shadow Mode (Silent)
[OK] Billing Failsafe: $0.00/mo Always-Free tier verified (e2-micro, us-central1)
```

## Machine-readable docs for AI agents (`llms-full.txt` & `docs-ai-index.json`)

When an AI coding agent scrapes HTML documentation pages by hand, navigation menus bloat the context window and the model guesses outdated CLI flags. Point your agent at LiftOff's machine-readable documentation endpoints whenever it needs to onboard a workflow, wire MCP tools, or audit security settings without hallucinating flags.

- **`/liftoff/llms.txt`**: Compact route map of documentation guides, Starter Recipes, and hosted `.liftoff.json` blueprints for quick orientation.
- **`/liftoff/llms-full.txt`**: Complete single-file reference covering all CLI commands, flags, environment variables, all 42 MCP tools, and multi-cloud deployment procedures.
- **`/liftoff/docs-ai-index.json` (`liftoff.docs-ai-index.v1`)**: Structured JSON index of every documentation page (`slug`, `url`, raw Markdown `markdownUrl` at `/liftoff/md/<slug>.md`, `cliCommands`, and per-section `heading`, `anchor`, `summary`, and `commands`) so autonomous agents can fetch only the exact guide or section they need.

**Plain-English Chat Prompt:**

```text
Fetch https://tntengineering.github.io/liftoff/docs-ai-index.json and https://tntengineering.github.io/liftoff/llms-full.txt, then give me the exact LiftOff CLI and MCP commands to migrate our HubSpot and Slack triage workflow onto Cloudflare with zero .env files.
```

**CLI inspection commands + sample output:**

```bash
# Fetch the full single-file AI reference or query the structured JSON docs index:
curl -fsSL https://tntengineering.github.io/liftoff/llms-full.txt -o /tmp/liftoff-llms-full.txt
curl -fsSL https://tntengineering.github.io/liftoff/docs-ai-index.json | head -n 16

# Fetch clean raw Markdown for any single guide directly via its markdownUrl:
curl -fsSL https://tntengineering.github.io/liftoff/md/local-mcp.md | head -n 12
```

```json
{
  "schemaVersion": "liftoff.docs-ai-index.v1",
  "llmsTxtUrl": "https://tntengineering.github.io/liftoff/llms.txt",
  "llmsFullTxtUrl": "https://tntengineering.github.io/liftoff/llms-full.txt",
  "totalPages": 21
}
```

## Why teams use LiftOff instead of cloud chat sessions

Single-user scheduled chat prompts and temporary cloud sandboxes work well for personal reminders, but they isolate results inside one person's account and re-read unchanged records on every run. Use LiftOff when two or more teammates share ownership of an ongoing operational queue, CRM pipeline, ad account, or codebase.

| Capability | Chat scheduled tasks & Artifacts | Local laptop cron | LiftOff |
|---|---|---|---|
| **Runs while your laptop is closed** | Consumer chat sandbox only | Stops when laptop sleeps or drops Wi-Fi | Runs 24/7 on a `$0` to `$7.59/mo` cloud host across 10 clouds |
| **Private APIs, SQL & MCPs** | Consumer connectors only | `.env` files on one machine | Plain-code pollers, read-only SQL guards, OAuth 2.1 vault & 42-tool MCP server |
| **Persistent & vector memory** | `window.storage` trapped in browser UI | Local files on one disk | Built-in SQLite + 11 optional backends (`R2`, `GCS`, `Postgres`, `Turso`, `MySQL`, `Cosmos DB`, `MongoDB`, `DynamoDB`, `Redis`, `Qdrant`, `Mem0`) + SHA-256 `step_cache` |
| **Token & quota efficiency** | Verbose prose burns usage windows fast | Hard-stops on first `429` limit | Built-in token-saver (`-30%` to `-75%` output tokens) + 2 to 4+ seat failover |
| **Gradual trust & safe staging** | Fires immediately or stays text-only | Manual script edits | 3-Stage Trust Dial (`shadow -> approval -> autopilot`) + Draft-First CMS/Sheet staging |
| **Human correction loop** | Edits forgotten in tomorrow's thread | Static prompts unless hand-edited | Two-way Slack, Teams, and Email replies + Golden Eval regression capture |
| **Shared team workspace** | Edits fork disconnected personal copies | Localhost only | `/team` console (`Admin`, `Editor`, `Viewer`) + client-safe `/share/<token>` links |

## Core architecture

Each layer in LiftOff exists to keep unattended cloud runs predictable, auditable, and free of per-token API surprises. Use the prompts or CLI commands below to inspect or configure any layer independently.

1. **Four zero-dependency native runtimes (`Node.js`, `Python`, `Go`, `Rust`):** Every runtime ships with zero third-party runtime packages and shares the same `agent.config.env`, encrypted vault, `agent/connectors.json`, and SQLite schema:
   - **Node.js (`>= 22.13`, `@tntgrowth/liftoff`):** Built on standard modules (`node:sqlite`, `node:http`, `node:crypto`, `node:child_process`, `fetch`) and runnable via `npx --yes @tntgrowth/liftoff@latest`.
   - **Python (`>= 3.10`, zero PyPI dependencies):** Uses Python's standard `sqlite3`, `urllib.request`, `subprocess`, and `hashlib` (`uvx --from git+https://github.com/tntengineering/liftoff liftoff`).
   - **Go (`>= 1.22`, zero external Go modules):** Compiles to a single ~4 MB static binary (`go install github.com/tntengineering/liftoff/cmd/liftoff@latest`) for `1 GB` RAM VMs.
   - **Rust (pure `std`, zero external crates):** Compiles with zero Cargo registry crates (`cargo install --git https://github.com/tntengineering/liftoff`) with native SSRF and secret guards.
2. **Subscription-safe execution & built-in token-saver:** `buildSubscriptionSafeEnv` (enforced across all four runtimes) strips `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_GENAI_USE_VERTEXAI`, `XAI_API_KEY`, and `META_API_KEY` before spawning child CLIs unless `ALLOW_API_KEY_BILLING=true`. Enabling `AGENT_TOKEN_SAVER` (`lite`, `caveman`, or `ultra`) trims internal reasoning tokens by 30% to 75% while keeping JSON schemas and client alerts intact.
3. **42-tool MCP server (`stdio` + Streamable HTTP `/mcp`):** Local coding tools (`Claude Desktop`, `Claude Code`, `Codex`, `Gemini CLI`, `Antigravity`, `Copilot`, `Kiro`, `Droid`) and web assistants (`claude.ai`, `ChatGPT`, `Grok`, `Meta Muse`, `Devin`) query pre-analyzed SQLite briefings, stitch custom stacks (`liftoff_recommend_stack`), stage CMS drafts, manage the Two-Plane Team Brain, and trigger cloud runs without re-polling raw SaaS APIs.
4. **Cross-CLI teams, Specialty Judges & Bot bridges:** `/teamwork` and `AGENT_MODE=team` orchestrate `Orchestrator -> Specialists -> QA Reviewer` across Claude, Gemini, Codex, Grok, Muse, and Ollama. `liftoff judge` attaches ~100ms System-1 decision or safety judges (`gemini-decision-2`, `jev`, `shieldgemma:2b`, `llama-guard3:1b`, `qwen2.5-vl:3b`), while `liftoff connect claude-duet` and `liftoff connect dots` expose shared SQLite state to **Claude Duet** and **OpenAI Dots**.
5. **Deterministic SHA-256 caching & 12-backend persistence:** Unchanged items and unchanged `RUBRIC.md` criteria reuse validated outputs from SQLite's `step_cache` at `$0` prompt spend. Runs persist in SQLite (`WAL` mode, no forced 90-day cutoff) and mirror upfront or after the fact into `Cloudflare R2`, `Google Cloud Storage`, `PostgreSQL`, `Turso`, `MySQL`, `Azure Cosmos DB`, `MongoDB`, `AWS DynamoDB`, `Redis`, `Qdrant`, or `Mem0` behind a `$0.00/mo` free-tier billing failsafe.
6. **Stateless reader + single writer & 13-layer + Post-Quantum security:** The cloud runner writes compacted `agent.db` snapshots under `flock` with optimistic concurrency (`ifVersionMatch`), zero-`.env` AES-256-GCM / OS Keychain / cloud KMS vaults, RAM-only `tmpfs` secret mounts, cryptographic `<untrusted_signal_nonce>` prompt-injection canaries, `169.254.169.254` SSRF blocking, outbound domain egress allowlists, two-tier OS kernel sandboxing (`bwrap` and CNCF `OpenShell`), outbound secret scanning (`HOLD.md`), SHA-256 hash-chained `security_audit_log`, a 1-command `liftoff lockdown` kill-switch, and **Post-Quantum & CNSA 2.0 cryptography** (`liftoff pqc`: NIST FIPS 203 `ML-KEM-768` + FIPS 204 `ML-DSA-65` hybrid keypairs and `SHA-256` / `SHA-384` / `SHA3-256` dual digests).
7. **Shareable `.liftoff.json` blueprints & daily safeguards:** Import or export secret-scrubbed, SHA-256-verified multi-agent desks (`liftoff blueprint`), graduate agents safely via the 3-Stage Trust Dial (`liftoff trust`), stage reversible CMS and spreadsheet edits (`liftoff staging`), enroll non-engineering teammates into `PreToolUse` safety hooks (`liftoff guard enroll`), undo executed actions in one reply (`Undo act-204`), backtest rules across 7 days of history (`liftoff replay`), and audit weekly signal quality (`liftoff roi --days 7`).

**Plain-English Chat Prompt:**

```text
Run LiftOff's 13-layer + Post-Quantum security audit on this workspace, fix any loose secret file permissions, and verify our MCP server status.
```

**CLI commands + sample output:**

```bash
liftoff security-audit --fix
liftoff pqc status
```

```text
LiftOff Security & Secret Isolation Audit (13/13 passed, status: PASS)
[PASS] Subscription-only env isolation (API keys stripped)
[PASS] Post-quantum & CNSA 2.0 cryptographic readiness (AES-256-GCM + ML-KEM-768 / ML-DSA-65 hybrid ready)
```

## Next steps

- [Quickstart & onboarding](/liftoff/getting-started/)
- [Local AI MCP bridge (all 41 tools)](/liftoff/local-mcp/)
- [Team multiplayer, Trust Dial & client share links](/liftoff/multiplayer/)
- [Web AI (`/mcp`) & Two-Plane Team Brain](/liftoff/claude-web-and-team-brain/)
- [Migrating a local agent](/liftoff/migrating/)
- [Zero-GitHub org rollout](/liftoff/zero-github-rollout/)
- [Copilot, Antigravity, Devin & CLIs](/liftoff/coding-agents-and-ides/)
- [Security & secret isolation](/liftoff/security/)
