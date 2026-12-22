---
title: Runtimes, Security & 12-Backend Persistence
description: Plain-English 5-step run lifecycle, four zero-dependency runtimes (Node.js, Python, Go, Rust), 13-layer + Post-Quantum security, 41-tool MCP server, and 12 persistence backends.
---

Scheduled prompts inside a browser chat tab lose context when the tab closes, spend usage caps re-reading unchanged data, and mix raw credentials into the same process as untrusted external text. LiftOff separates credentialed data collection, read-only AI evaluation, staged human approvals, and stateless team dashboards into distinct boundaries with zero runtime npm, pip, Go, or Cargo dependencies.

Use this page when reviewing LiftOff with your security or infrastructure team, choosing between the **Node.js**, **Python**, **Go**, and **Rust** runtimes, or connecting external SQL and vector memory backends.

## How a LiftOff Run Works End-to-End

Every scheduled or webhook-triggered run follows the same five-step sequence (`src/agent/pipeline.ts`), solving duplicate token burn and race conditions between cloud workers and human teammates:

1. **Sync state and team feedback (`sync`):** Acquires a single-writer file lock (`flock`), checks whether cloud storage holds a newer `db/agent.db` generation, and merges append-only teammate notes, `@owner` assignments, and approval decisions (`annotations/*.json`) without overwriting concurrent browser activity.
2. **Collect and scrub only what changed (`collect`):** Polls configured APIs, watched folders, read-only SQL warehouses, or signed webhooks using saved cursors in SQLite. Inbound secrets are redacted before touching disk, untrusted external text is wrapped in per-batch cryptographic prompt-injection canary tags, and any item whose SHA-256 digest already matches `step_cache` is skipped at `$0` prompt cost.
3. **Evaluate inside a read-only, $0-API-bill sandbox (`evaluate`):** Spawns your flat-rate subscription CLI (`claude`, `codex`, `gemini`) or local open-weight model (`ollama`) inside an OS sandbox (`bwrap` or CNCF OpenShell) with per-token API keys stripped (`buildSubscriptionSafeEnv`). Every output is validated against `ITEM_EVALUATION_SCHEMA` and `[ev-...]` evidence citation rules, with optional ~100ms System-1 Specialty Judges scoring confidence.
4. **Stage risky writes and scan for secrets (`gates`):** Intercepts external client emails, budget edits, CMS live publishes, and browser form submissions into `/actions` for human approval. Before anything uploads, `db.scanForSecrets()` and `scanForLeakedSecrets()` inspect all tables and reports; any leaked token aborts publication and writes `HOLD.md`.
5. **Publish snapshot and notify (`publish`):** Compacts SQLite via `VACUUM INTO`, uploads `db/agent.db` using optimistic version locking (`HTTP 412` guard) alongside a point-in-time `db/backups/agent-<runId>.db` archive, mirrors records to optional external databases, and sends action-required digests to Slack, Microsoft Teams, or webhooks.

**Plain-English Chat Prompt (Claude, Codex, Gemini, Antigravity, or Cursor):**

```text
Run liftoff doctor and liftoff security-audit on my workspace, explain each check in plain English, and execute one local pipeline run so I can inspect the SQLite output.
```

**CLI commands, flags, and sample output:**

```bash
# Verify runtime health, subscription login, storage reachability, and retention:
liftoff doctor

# Execute one end-to-end pass (sync -> collect -> evaluate -> gates -> publish):
liftoff run
```

```text
=== Agent Doctor: Revenue Ops Radar (revenue-ops-radar) ===

[ok] Node.js v22.14.0 (built-in node:sqlite available)
[ok] Zero per-token LLM API keys in environment (subscription-only billing)
[ok] Subscription CLI "claude" authenticated (Claude Max OAuth session active)
[ok] Storage backend "gcs://my-gcp-proj-revenue-ops-radar" reachable (remote db version=1740912, 184320 bytes)
[ok] Primary DB: SQLite WAL (unlimited row retention on disk)
[ok] Backup archive: 365 days in db/backups/ (BACKUP_RETENTION_DAYS=365)
```

## Four zero-dependency runtimes

Teams should not have to install a foreign language toolchain or audit hundreds of transitive packages just to run a scheduled agent. LiftOff ships **four native runtimes** (`Node.js >= 22.13`, `Python >= 3.10`, `Go >= 1.22`, and pure-`std` `Rust`) that read and write the same `agent.config.env`, `agent/secrets.vault.enc`, `agent/connectors.json`, and SQLite schema without native C++ addons. Use Node.js when hosting the full browser UI and HTTP `/mcp` server, Python in data engineering repos, or Go and Rust for tiny static binaries on `1 GB` VMs.

| Runtime | Install / Entrypoint | Standard-library primitives | Best fit |
|---|---|---|---|
| **Node.js (`>= 22.13`)** | `npx --yes @tntgrowth/liftoff` (`src/cli.ts`) | `node:sqlite`, `node:http`, `node:crypto`, `node:child_process`, `fetch` | Full pipeline, `/setup` Studio, multiplayer UI, and 41-tool Streamable HTTP + stdio MCP server |
| **Python (`>= 3.10`)** | `uvx --from git+https://github.com/tntengineering/liftoff liftoff` (`python/liftoff_runtime/cli.py`) | `sqlite3`, `urllib.request`, `subprocess`, `hashlib` | Data, analytics, and Python-first engineering teams |
| **Go (`>= 1.22`)** | `go install github.com/tntengineering/liftoff/cmd/liftoff@latest` (`cmd/liftoff/main.go`) | `net/http`, `crypto/sha256`, `os/exec`, `encoding/json` | Single static binary daemon on `1 GB` free-tier VMs (`e2-micro`, `Standard_B1s`) |
| **Rust (pure `std`)** | `cargo install --git https://github.com/tntengineering/liftoff` (`runtimes/rust/src/main.rs`) | `std::process`, `std::fs`, `std::env` (0 Cargo crates) | Minimal binary size, fast CLI orchestration, and strict SSRF/secret guards |

**Plain-English Chat Prompt:**

```text
Bootstrap a LiftOff workspace named "Support Triage Desk" using whichever runtime is already installed on this machine (Node, Python, Go, or Rust) and wire the 41-tool MCP server into my local AI clients.
```

**CLI commands across all four runtimes:**

```bash
# Node.js (>= 22.13):
npx --yes @tntgrowth/liftoff init "Support Triage Desk" --dest ./support-triage-desk

# Python (>= 3.10):
uvx --from git+https://github.com/tntengineering/liftoff liftoff init "Support Triage Desk"

# Go (>= 1.22, ~4 MB static binary):
go install github.com/tntengineering/liftoff/cmd/liftoff@latest && liftoff init "Support Triage Desk"

# Rust (0 Cargo crates):
cargo install --git https://github.com/tntengineering/liftoff && liftoff init "Support Triage Desk"
```

## 13-layer + Post-Quantum (`ML-KEM-768` & `ML-DSA-65`) defense-in-depth

Unattended agents read untrusted external emails, tickets, and web pages while running on cloud infrastructure. Without layered isolation, a crafted prompt or misconfigured environment variable can trigger surprise per-token API bills, read cloud metadata credentials, or exfiltrate secrets. Run `liftoff security-audit` before deploying or during compliance reviews to verify all **13-layer + Post-Quantum (`ML-KEM-768` & `ML-DSA-65`)** controls:

1. **Subscription-safe child environments (`buildSubscriptionSafeEnv`):** Strips `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_GENAI_USE_VERTEXAI`, `XAI_API_KEY`, and `META_API_KEY` across all four runtimes unless `ALLOW_API_KEY_BILLING=true`.
2. **Prompt-injection workspace sandbox (`AGENT_SANDBOX=read-only`):** Restricts `codex exec` (`-s read-only --skip-git-repo-check --ephemeral --output-schema <schema.json>`), `claude -p` (`--output-format json --json-schema <schema> --tools ""` or `Read`, `Glob`, `Grep`, `LS`), `gemini` (`read_file`, `list_directory`, `glob`, `search_file_content`), `grok`, and `muse` so inbound data cannot modify workspace code.
3. **AES-256-GCM vault and secret file hygiene (`liftoff vault`):** Replaces plaintext `.env` files with OS Keychain + `AES-256-GCM` locally and `/run/<slug>` RAM `tmpfs`, `systemd-creds`, Cloudflare KMS, or AWS SSM `SecureString` in the cloud.
4. **SSRF and cloud metadata firewall (`assertSafeExternalUrl`):** Blocks `169.254.169.254`, `metadata.google.internal`, `fd00:ec2::254`, RFC1918 private LANs, and loopback daemon ports on every outbound fetch and redirect hop.
5. **Free-tier-first billing failsafe (`AGENT_BILLING_FAILSAFE`):** Defaults to `$0.00/mo` cloud tiers and halts paid VM or oversized model provisioning unless `--allow-paid` is explicitly approved.
6. **Outbound SQLite secret publication gate (`db.scanForSecrets()`):** Scrubs inbound payloads during collection (`src/agent/collector.ts`) and scans every SQLite table and HTML report before upload, writing `HOLD.md` on any match.
7. **Tamper-evident audit chain (`security_audit_log`):** Records approvals, host migrations, and lockdowns in a SHA-256 hash-chained SQLite ledger verified on every audit.
8. **Loopback-only open-weight inference (`OLLAMA_HOST`):** Binds local Ollama models strictly to `127.0.0.1:11434` (`0` public network ports).
9. **Cryptographic prompt-injection canary quarantine (`quarantineUntrustedSignal`):** Encloses external text inside per-batch `<untrusted_signal_<nonce>>` tags and defangs spoofed `<system>` or rubric delimiters, paired with deterministic JSON schemas and optional ~100ms System-1 Specialty Judges (`gemini-decision-2`, `jev`, `shieldgemma:2b`, `llama-guard3:1b`, `qwen2.5-vl:3b`).
10. **Outbound domain egress policy (`AGENT_ALLOWED_EGRESS_HOSTS`):** Optional exact-domain and wildcard (`*.atlassian.net`) outbound host allowlist.
11. **Two-tier OS kernel, command, and path confinement (`liftoff sandbox`):** Executes Linux child CLIs inside a zero-RAM `bubblewrap` (`bwrap`) mount/PID/`tmpfs` namespace (`AGENT_SANDBOX_DRIVER="auto"`, masking `/run`, `~/.ssh`, `~/.aws`, and `.secrets.env`), with opt-in CNCF **OpenShell** (`liftoff sandbox set openshell`) Landlock ABI v3 + `seccomp_unotify` + L7 egress proxy confinement on `>= 4 GB` RAM / Linux `>= 6.2`, plus `inspectCommandSafety()` and `assertWorkspacePathConfined()`.
12. **Hardened HTTP headers, auth rate limiting, and emergency kill-switch (`liftoff lockdown`):** Serves `X-Frame-Options: DENY` and `CSP frame-ancestors 'none'`, keeps `/setup` disabled (`404`) outside `127.0.0.1`, rate-limits failed auth attempts (`429`), and freezes all runs and staged actions in one command via `liftoff lockdown`.
13. **Post-Quantum and CNSA 2.0 cryptography (`liftoff pqc`):** Combines Grover-resistant `AES-256-GCM` and dual `SHA-256` + `SHA-384` + `SHA3-256` digests (`computeQuantumSafeDualDigest`) with hybrid NIST FIPS 203 **`ML-KEM-768` + `X25519`** key encapsulation (`hybrid-ml-kem-768-x25519`) and NIST FIPS 204 **`ML-DSA-65` + `Ed25519`** digital signatures (`hybrid-ml-dsa-65-ed25519`) when running on OpenSSL 3.5+ / Node 24+, falling back cleanly to classical-hardened `X25519-HKDF-SHA512` and `Ed25519-SHA512` on older OpenSSL builds.

**Plain-English Chat Prompt:**

```text
Run the 13-layer security audit, check our Post-Quantum ML-KEM-768 and ML-DSA-65 capability status, and generate hybrid post-quantum signing and encryption keypairs in .agent-data/pqc-keys.
```

**CLI commands, flags, and sample output:**

```bash
# Run all 13 security + PQC checks and auto-fix local file permissions:
liftoff security-audit --fix

# Inspect CNSA 2.0 + ML-KEM-768 / ML-DSA-65 support, generate hybrid keys, or hash an artifact:
liftoff pqc status
liftoff pqc keygen --out .agent-data/pqc-keys
liftoff pqc digest agent/RUBRIC.md

# Inspect OS kernel sandbox driver or engage emergency lockdown:
liftoff sandbox status
liftoff lockdown --reason "Investigating upstream webhook spike"
```

```text
LiftOff Security & Secret Isolation Audit (13/13 passed, status: PASS)
[PASS] Subscription-only env isolation (API keys stripped)
[PASS] Indirect prompt-injection canary & delimiter quarantine
[PASS] Destructive command, workspace path & OS sandbox confinement
[PASS] Post-quantum & CNSA 2.0 cryptographic readiness
       AES-256-GCM + SHA-256/SHA-384/SHA3-256; active suites: hybrid-ml-kem-768-x25519 & hybrid-ml-dsa-65-ed25519.
```

## Single-writer SQLite + stateless UI & 41-tool MCP concurrency

Traditional multi-user agent apps require an always-on relational database server ($15 to $50/mo) so browser edits and background jobs do not corrupt state. LiftOff keeps storage at `$0.00/mo` by pairing one single-writer background runner with stateless read-only HTTP and MCP servers. Use this architecture whenever multiple teammates and AI clients (`claude.ai`, ChatGPT, Cursor, Claude Code, Codex, Gemini) read and annotate the same live desk simultaneously:

1. **Runner (`flock` single writer):**
   - Checks remote `db/agent.db` generation (`generation` on GCS, `ETag` on S3/R2) and downloads only when newer.
   - Merges append-only `annotations/*.json` objects (`INSERT ... ON CONFLICT(id) DO NOTHING`).
   - Runs evaluations in WAL mode (with `AGENT_CONTEXT_SLIMMER=balanced` trimming inbound JSON/email/log bloat by 50% to 80%, SQLite FTS5 BM25 + recency-decay scoped memory routing, and optional `AGENT_TOKEN_SAVER=caveman` cutting output tokens by ~65%), caches deterministic digests in `step_cache`, exports scrubbed OTLP/Langfuse/Phoenix/PostHog spans, executes secret/size gates, compacts via `VACUUM INTO`, and uploads with `ifVersionMatch` optimistic locking (`HTTP 412` guard) plus a point-in-time `db/backups/agent-<runId>.db` snapshot (`BACKUP_RETENTION_DAYS`, default `365` days or `0` to keep backups without auto-deletion).
2. **UI and 41-tool MCP servers (stateless readers):**
   - Poll `statObject("db/agent.db")` at most once per 60s (or immediately on `?refresh=1`) and open read-only SQLite connections, including bridges to **Claude Duet** (`liftoff connect claude-duet`), **OpenAI Dots** (`liftoff connect dots`), and **OpenBot** (`liftoff connect openbot`).
   - Expose all **41 MCP tools** over local `stdio` (`liftoff mcp`) and authenticated Streamable HTTP (`POST /mcp`) while writing operator actions (`POST /annotations`, `POST /trigger`, Slack/Teams/Email replies) as append-only objects so human edits never race an active VM run.

**Plain-English Chat Prompt:**

```text
Connect my local Claude Desktop, Claude Code, Codex, and Gemini CLI to this agent's 41-tool MCP server and run a post-deploy live verification check.
```

**CLI commands and sample output:**

```bash
# Register the 41-tool stdio or remote HTTP MCP server across local AI clients:
liftoff install-mcp
liftoff join https://my-agent-ui.a.run.app/mcp

# Run self-probes across SQLite WAL, secret redaction, /mcp auth, and SSRF guards:
liftoff verify-live
```

```text
[OK] Wired 41-tool LiftOff MCP server into Claude Desktop, Claude Code, Codex, and Gemini CLI.
[OK] Live verification passed: SQLite WAL readable, secret redaction active, SSRF metadata blocked.
```

## 12 persistence & semantic memory backends (`$0` free-tier failsafe)

Built-in SQLite (`agent.db`) stores past `runs`, `items`, `annotations`, and `learned_rules` with no forced 90-day cutoff for as long as your server disk has space. When your BI dashboards, data analysts, or semantic search workflows need external SQL tables or vector embeddings, add any of 12 persistence backends (`sqlite`, `r2`, `gcs`, `postgres`, `turso`, `mysql`, `cosmosdb`, `mongodb`, `dynamodb`, `redis`, `qdrant`, `mem0`) upfront during `liftoff init --persistence <id>` or months later via `liftoff persistence add <id>` without losing historical data.

**Plain-English Chat Prompt:**

```text
List all 12 persistence backends and their $0 free tiers, connect Cloudflare R2 for snapshot storage plus Qdrant for vector search, and dry-run a backfill of our existing SQLite history.
```

**CLI commands, flags, and sample output:**

```bash
# List all 12 persistence & vector backends with free-tier quotas:
liftoff persistence list

# Add Qdrant vector search, Azure Cosmos DB, MongoDB Atlas M0, or Cloudflare R2 ($0 free tiers):
liftoff persistence add qdrant --url "https://cluster.qdrant.io"
liftoff persistence add cosmosdb --url "https://acct.documents.azure.com:443/"
liftoff persistence add r2 --bucket "my-agent-snapshots"

# Backfill existing SQLite runs, items, annotations, and learned rules:
liftoff persistence backfill --engine qdrant --dry-run
liftoff db-sync --engine postgres --limit 250
```

```text
Configured persistence target "qdrant" (tier=free, $0.00/mo failsafe verified).
[dry-run] Backfill preview: 142 items, 28 annotations, and 9 active learned_rules queued for qdrant.
```
