# Technical Architecture

This document details how Subscription Agent Starter executes headless subscription CLIs safely, prevents surprise per-token API billing, caches unchanged evaluations in embedded SQLite, and synchronizes state with an optional stateless UI across GCS or S3/R2.

---

## 1. Zero-Dependency Runtime & Built-In `node:sqlite`

- **Zero Runtime `npm` Packages:** All core functionality (`src/storage/`, `src/cli-runner/`, `src/security/`, `src/server/`, `src/agent/`) uses standard Node.js `>= 22.13.0` / Node 24 LTS built-ins (`node:sqlite`, `node:http`, `node:crypto`, `node:child_process`, `node:util`, and `fetch`).
  - Eliminates `node-gyp` C++ compilation on `e2-micro` VMs and slim Docker images.
  - Minimizes supply-chain attack surface and avoids version conflicts when you install packages for your own agent connectors.

---

## 2. Subscription-Only CLI Execution & Prompt-Injection Defense

Implemented in [`src/cli-runner/executor.ts`](../src/cli-runner/executor.ts) and [`src/cli-runner/steps.ts`](../src/cli-runner/steps.ts):

1. **API-Key Isolation (`buildSubscriptionSafeEnv`):**
   - Automatically strips `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` from child CLI environments unless `ALLOW_API_KEY_BILLING=true` is explicitly set—preventing ambient laptop/CI environment variables from charging per-token API credits instead of your Claude or Codex subscription.
2. **Read-Only Sandboxing:**
   - **Codex (`codex exec`):** Runs with `-s read-only --skip-git-repo-check --ephemeral --output-schema <schema.json>` in structured steps so untrusted inbound ticket/email/alert text cannot mutate files or execute shell commands.
   - **Claude Code (`claude -p`):** Runs with `--output-format json --json-schema <schema> --tools ""` in structured steps, and restricts tools to `Read,Glob,Grep,LS` in `read-only` workspace mode unless `AGENT_SANDBOX=workspace-write` is configured.
3. **Validation + Automatic Targeted Single Retry:**
   - Every batch evaluation is validated against both `ITEM_EVALUATION_SCHEMA` (`src/cli-runner/schema-validator.ts`) and custom semantic rules (e.g., verifying cited `[ev-...]` IDs exist in that specific item's packet).
   - If any item fails schema or semantic validation, `runStructuredBatchStep` automatically executes **one targeted retry** containing only the failed item IDs and their exact validation errors.

---

## 3. Canonical SHA-256 Step Caching (`step_cache`)

- Before invoking `claude` or `codex`, `runStructuredBatchStep` computes a deterministic SHA-256 digest of `canonicalJson({ step, rubricHash, schemaHash, data })`.
- Hits in SQLite's `step_cache` reuse the validated output immediately—keeping daily cloud runs fast and conserving subscription rate limits unless an item's evidence or [`agent/RUBRIC.md`](../agent/RUBRIC.md) changes.

---

## 4. Single-Writer SQLite + Stateless Reader Concurrency Model

Implemented in [`src/storage/db.ts`](../src/storage/db.ts) and [`src/server/serve.ts`](../src/server/serve.ts):

- **Runner VM (Single Writer under `flock`):**
  1. Checks remote `db/agent.db` version (`generation` on GCS, `ETag` on S3/R2) and downloads only when changed.
  2. Pulls and idempotently merges all append-only `annotations/*.json` objects (`INSERT ... ON CONFLICT(id) DO NOTHING`).
  3. Runs the pipeline in SQLite WAL mode, evaluates **Publication & Secret Gates** (`scanForSecrets` + HTML secret scan + 512 KB report bound), and writes `HOLD.md` without publishing if any gate fails.
  4. Compacts a clean single-file snapshot via `VACUUM INTO` (`agent.db` retains past runs with no forced cutoff), uploads `db/agent.db` with `ifVersionMatch` optimistic concurrency (`HTTP 412` protection), writes a point-in-time archive at `db/backups/agent-<runId>.db` (`BACKUP_RETENTION_DAYS`, `365` default or `0` to keep backups without auto-deletion), and optionally mirrors into PostgreSQL (`Supabase`, `Neon`, `RDS`, `Cloud SQL`), Turso (`libSQL`), or MySQL via `src/storage/external-db.ts`.
- **Optional UI Server (Stateless Reader + Append-Only Event Writer):**
  - Polls `statObject("db/agent.db")` at most once per 60 seconds (or immediately on `?refresh=1`), downloading into `/tmp` only when the remote version advances, and opens read-only SQLite connections per request.
  - Operator actions (`POST /annotations` and `POST /trigger`) write append-only JSON objects to object storage, guaranteeing **zero lost edits** even if the VM runner is mid-execution at that exact moment.
