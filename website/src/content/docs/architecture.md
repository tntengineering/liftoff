---
title: Runtimes, Security & 12-Backend Persistence
description: Multi-runtime internals (Node.js, Python, Go, Rust), 12-layer security, System-1 specialty judges, and 12 persistence and vector memory backends.
---

LiftOff ships **four zero-dependency native runtimes** (`Node.js >= 22.13`, `Python >= 3.10`, `Go >= 1.22`, and pure-`std` `Rust`) that read and write the same `agent.config.env`, `agent/secrets.vault.enc`, `agent/connectors.json`, and SQLite schema without native C++ addons or third-party supply-chain bloat.

## Four zero-dependency runtimes

| Runtime | Install / Entrypoint | Standard-library primitives | Best fit |
|---|---|---|---|
| **Node.js (`>= 22.13`)** | `npx --yes @tntgrowth/liftoff` (`src/cli.ts`) | `node:sqlite`, `node:http`, `node:crypto`, `node:child_process`, `fetch` | Full pipeline, `/setup` Studio, multiplayer UI, and 36-tool Streamable HTTP + stdio MCP server |
| **Python (`>= 3.10`)** | `uvx --from git+https://github.com/tntengineering/liftoff liftoff` (`python/liftoff_runtime/cli.py`) | `sqlite3`, `urllib.request`, `subprocess`, `hashlib` | Data, analytics, and Python-first engineering teams |
| **Go (`>= 1.22`)** | `go install github.com/tntengineering/liftoff/cmd/liftoff@latest` (`cmd/liftoff/main.go`) | `net/http`, `crypto/sha256`, `os/exec`, `encoding/json` | Single static binary daemon on `1 GB` free-tier VMs (`e2-micro`, `Standard_B1s`) |
| **Rust (pure `std`)** | `cargo install --git https://github.com/tntengineering/liftoff` (`runtimes/rust/src/main.rs`) | `std::process`, `std::fs`, `std::env` (0 Cargo crates) | Minimal binary size, fast CLI orchestration, and strict SSRF/secret guards |

## Defense-in-depth invariants

1. **Subscription-safe child environments (`buildSubscriptionSafeEnv`):** Strips `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_GENAI_USE_VERTEXAI`, `XAI_API_KEY`, and `META_API_KEY` across all four runtimes unless `ALLOW_API_KEY_BILLING=true`.
2. **Two-tier OS kernel & CLI read-only sandboxing (`liftoff sandbox`):**
   - Linux child CLIs execute inside a zero-RAM `bubblewrap` (`bwrap`) mount/PID/`tmpfs` namespace (`AGENT_SANDBOX_DRIVER="auto"`, masking `/run` secrets, `~/.ssh`, `~/.aws`, and `.secrets.env`), with opt-in CNCF **OpenShell** (`liftoff sandbox set openshell`) Landlock ABI v3 + `seccomp_unotify` + L7 egress proxy confinement on `>= 4 GB` RAM / Linux `>= 6.2` or Kubernetes gateways.
   - `codex exec` runs with `-s read-only --skip-git-repo-check --ephemeral --output-schema <schema.json>` during structured evaluation.
   - `claude -p` runs with `--output-format json --json-schema <schema> --tools ""` in structured steps and restricts tools to `Read,Glob,Grep,LS` when `AGENT_SANDBOX=read-only`.
   - `gemini` restricts workspace `read-only` tools to `read_file,list_directory,glob,search_file_content`, while `grok` (`Grok Build`) and `muse` (`Muse Code`) execute with workspace isolation and schema enforcement.
3. **Deterministic JSON Schema + System-1 Specialty Judges:** Every batch output is checked against `ITEM_EVALUATION_SCHEMA` and citation rules (`[ev-...]`). Teams can also attach ~100ms System-1 decision or safety judges (`gemini-decision-2`, `jev`, `shieldgemma:2b`, `llama-guard3:1b`, `qwen2.5-vl:3b`) via `liftoff judge set <model>` to score outputs with calibrated probabilities and zero prose tokens.
4. **Inbound & outbound secret gates + SSRF firewall:**
   - `src/agent/collector.ts` scrubs tokens from inbound payloads before persistence, and `assertSafeExternalUrl` blocks cloud metadata endpoints (`169.254.169.254`, `metadata.google.internal`).
   - Before publishing `agent.db` or `report.html`, `db.scanForSecrets()` and `scanForLeakedSecrets()` inspect all outbound records. Any match aborts publication and writes `HOLD.md`.
5. **Local-only `/setup` wizard & emergency lockdown:** `/setup` and `/setup/*` routes return `404` unless `enableLocalSetupWizard: true` (`npm run setup` bound to `127.0.0.1`), and `liftoff lockdown` freezes scheduled runs and staged actions in one command.

## Single-writer SQLite + stateless UI concurrency

1. **Runner (`flock` single writer):**
   - Checks remote `db/agent.db` generation (`generation` on GCS, `ETag` on S3/R2) and downloads when newer.
   - Merges append-only `annotations/*.json` objects (`INSERT ... ON CONFLICT(id) DO NOTHING`).
   - Runs evaluations in WAL mode (with `AGENT_CONTEXT_SLIMMER=balanced` trimming inbound JSON/email/log bloat by 50% to 80%, SQLite FTS5 BM25 + recency-decay scoped memory routing, and optional `AGENT_TOKEN_SAVER=caveman` cutting output tokens by ~65%), caches deterministic digests in `step_cache`, exports scrubbed OTLP/Langfuse/Phoenix/PostHog spans, executes secret/size gates, compacts via `VACUUM INTO`, and uploads with `ifVersionMatch` optimistic locking (`HTTP 412` guard) plus a point-in-time `db/backups/agent-<runId>.db` snapshot (`BACKUP_RETENTION_DAYS`, default `365` days or `0` to keep backups without auto-deletion).
2. **UI & MCP servers (stateless readers):**
   - Poll `statObject("db/agent.db")` at most once per 60s (or immediately on `?refresh=1`) and open read-only SQLite connections, including bridges to **Claude Duet** (`liftoff connect claude-duet`) and **OpenAI Dots** (`liftoff connect dots`).
   - Write operator actions (`POST /annotations`, `POST /trigger`, Slack/Teams/Email replies) as append-only objects so human edits never race an active VM run.

## 12 persistence & semantic memory backends (`$0` free-tier failsafe)

- **No forced 90-day cutoff in `agent.db`:** Built-in SQLite keeps past `runs`, `items`, `annotations`, and `learned_rules` for as long as your server disk has space.
- **Configure upfront or after the fact:** Choose any of 12 backends (`sqlite`, `r2`, `gcs`, `postgres`, `turso`, `mysql`, `cosmosdb`, `mongodb`, `dynamodb`, `redis`, `qdrant`, `mem0`) during `liftoff init --persistence <id>` or add one months later via `liftoff persistence add <id>` and backfill historical runs:

```bash
# List all 12 persistence & vector backends with free-tier quotas
liftoff persistence list

# Add Qdrant vector search, Azure Cosmos DB, MongoDB Atlas M0, or Cloudflare R2 ($0 free tiers)
liftoff persistence add qdrant --url "https://cluster.qdrant.io"
liftoff persistence add cosmosdb --url "https://acct.documents.azure.com:443/"
liftoff persistence add r2 --bucket "my-agent-snapshots"

# Backfill existing SQLite runs, items, annotations, and learned rules
liftoff persistence backfill --engine qdrant --dry-run
liftoff db-sync --engine postgres --limit 250
```
