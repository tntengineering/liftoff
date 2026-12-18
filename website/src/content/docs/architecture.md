---
title: Security, SQLite & External DBs
description: Zero-dependency Node.js internals, unlimited SQLite history, optional PostgreSQL / Turso / MySQL sync, prompt-injection sandboxing, and secret gates.
---

LiftOff is implemented strictly with Node.js `>= 22.13` built-in modules (`node:sqlite`, `node:http`, `node:crypto`, `node:child_process`, `fetch`), avoiding native C++ addons and third-party runtime dependencies.

## Defense-in-depth invariants

1. **Subscription-safe child environments (`buildSubscriptionSafeEnv`):** Strips `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, and `GOOGLE_GENAI_USE_VERTEXAI` unless `ALLOW_API_KEY_BILLING=true`.
2. **Read-only sandboxing for untrusted inputs:**
   - `codex exec` runs with `-s read-only --skip-git-repo-check --ephemeral --output-schema <schema.json>` during structured evaluation.
   - `claude -p` runs with `--output-format json --json-schema <schema> --tools ""` in structured steps and restricts tools to `Read,Glob,Grep,LS` when `AGENT_SANDBOX=read-only`.
3. **Deterministic JSON Schema + 1-pass semantic retry:** Every batch output is checked against `ITEM_EVALUATION_SCHEMA` and citation rules (`[ev-...]`). Failed items trigger a single targeted retry containing only the failed IDs and exact validation errors.
4. **Inbound & outbound secret gates:**
   - `src/agent/collector.ts` scrubs tokens from inbound payloads before persistence.
   - Before publishing `agent.db` or `report.html`, `db.scanForSecrets()` and `scanForLeakedSecrets()` inspect all outbound records. Any match aborts publication and writes `HOLD.md`.
5. **Local-only `/setup` wizard:** `/setup` and `/setup/*` routes return `404` unless `enableLocalSetupWizard: true` (`npm run setup` bound to `127.0.0.1`).

## Single-writer SQLite + stateless UI concurrency

1. **Runner (`flock` single writer):**
   - Checks remote `db/agent.db` generation (`generation` on GCS, `ETag` on S3/R2) and downloads when newer.
   - Merges append-only `annotations/*.json` objects (`INSERT ... ON CONFLICT(id) DO NOTHING`).
   - Runs evaluations in WAL mode, caches deterministic digests in `step_cache`, executes secret/size gates, compacts via `VACUUM INTO`, and uploads with `ifVersionMatch` optimistic locking (`HTTP 412` guard) plus a point-in-time `db/backups/agent-<runId>.db` snapshot (`BACKUP_RETENTION_DAYS`, default `365` days or `0` for unlimited).
2. **UI server (stateless reader):**
   - Polls `statObject("db/agent.db")` at most once per 60s (or immediately on `?refresh=1`) and opens read-only SQLite connections.
   - Writes operator actions (`POST /annotations`, `POST /trigger`) as append-only objects so human edits never race an active VM run.

## Unlimited retention & external database mirrors (PostgreSQL, Turso, MySQL)

- **No 90-day cutoff in `agent.db`:** Primary SQLite (`node:sqlite` in WAL mode) never auto-deletes historical `runs`, `items`, `annotations`, or `learned_rules`. A single file scales comfortably to tens of gigabytes and millions of evaluated items with sub-millisecond local reads.
- **Configurable backup retention:** Only the cloud object-storage point-in-time archive (`db/backups/agent-<runId>.db`) applies a retention lifecycle (`BACKUP_RETENTION_DAYS="365"` by default). Set `BACKUP_RETENTION_DAYS="0"` (or `"unlimited"`) to keep every historical snapshot forever.
- **Optional external database mirror (`src/storage/external-db.ts`):** When you want BI dashboards (Metabase, Superset, Grafana) or multi-region relational queries across a large fleet, set `EXTERNAL_DB_ENGINE` in `agent.config.env`:

```bash
# Option A: PostgreSQL (Supabase, Neon, AWS RDS, Google Cloud SQL, DigitalOcean Managed PG)
EXTERNAL_DB_ENGINE="postgres"
EXTERNAL_DB_URL="postgresql://user:pass@ep-example.us-east-2.aws.neon.tech/liftoff?sslmode=require"

# Option B: Turso / libSQL (zero-CLI HTTP /v2/pipeline sync over built-in fetch)
EXTERNAL_DB_ENGINE="turso"
TURSO_DATABASE_URL="libsql://my-agent-org.turso.io"
TURSO_AUTH_TOKEN="your-turso-token"

# Option C: MySQL / MariaDB / PlanetScale / TiDB
EXTERNAL_DB_ENGINE="mysql"
EXTERNAL_DB_URL="mysql://user:pass@db.internal:3306/liftoff?ssl-mode=REQUIRED"
```

Run an immediate backfill or preview the generated DDL/upsert SQL at any time:

```bash
liftoff db-sync --dry-run
liftoff db-sync --engine postgres --limit 250
```
