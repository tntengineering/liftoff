# Subscription Agent Starter

Turnkey TypeScript starter template for migrating a working local **Claude Code** (`claude`) or **OpenAI Codex** (`codex`) agent from your computer to the cloud—running autonomously on a schedule or on-demand trigger with **zero per-token LLM API billing** and an **optional portable web UI** that can live on GCP Cloud Run, Fly.io, Render, Vercel, or nowhere at all.

---

## Why This Starter Exists

Most developers prototype useful agents locally using their flat-rate **Claude Pro/Max/Team** or **ChatGPT Plus/Pro/Team (Codex)** subscription. Moving that agent to run unattended in the cloud usually forces an unpleasant rewrite onto per-token LLM SDKs, managed databases, and complex queues.

Inspired by production operations in [`tntengineering/engineering-desk`](https://github.com/tntengineering/engineering-desk), this template keeps what already works on your laptop and wraps it in battle-tested cloud primitives:

- **Zero Surprise Token Bills:** Invokes `claude -p` or `codex exec` headlessly under a dedicated non-root VM user—and strips `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` from child environments by default so runs strictly bill your subscription.
- **Supports Both Agent Styles:**
  1. **Workspace / Skill Agents (`agent/workspace/`):** Drop in your existing `CLAUDE.md`, `AGENTS.md`, `.claude/` skills, `.mcp.json`, and scripts.
  2. **Structured Pipeline Agents (`src/agent/` + `agent/RUBRIC.md`):** Collect external signals, evaluate batches in a read-only sandbox with strict JSON Schemas, cache unchanged items by canonical SHA-256 in SQLite, and auto-retry validation failures once.
- **~$0–$7/mo Cloud Footprint:** Runs on an `e2-micro` GCE VM (provisioned with a **4 GB swapfile** to prevent OOMs and **RAM-only `tmpfs` secret materialization** from Secret Manager) with embedded **Node.js `node:sqlite`** replicated to object storage (`GCS` or `S3`/`R2`).
- **Optional, Decoupled UI:** Run the built-in dashboard + JSON API on **GCP Cloud Run behind Identity-Aware Proxy (IAP)**, host it anywhere else (**Fly.io, Render, Railway, Docker, Cloudflare Access**, or a custom **Vercel/Next.js** frontend), or set `UI_ENABLED=false` for a pure headless runner.

---

## System Architecture

```mermaid
flowchart LR
  SRC["External Sources (GitHub / Slack / Linear / APIs)"] --> VM["Runner VM (systemd Timer + Trigger Watcher)"]
  SUB["Subscription CLI (Claude Code / Codex)"] --> VM
  SEC["Secret Manager -> RAM tmpfs (/run/agent)"] --> VM
  VM -->|"WAL + VACUUM INTO + Secret Scan"| DB["Embedded SQLite (agent.db)"]
  DB <-->|"Conditional Sync + 90d Backups + Annotations"| OBJ["Object Storage (GCS / S3 / R2 / Local)"]
  OBJ <-->|"Stateless Read + Append-Only Events"| UI["Optional Web UI & JSON API (Cloud Run IAP / Fly / Render / Any)"]
  GH["GitHub main Push"] -->|"Keyless OIDC WIF"| CB["Cloud Build -> Artifact Registry"]
  CB -->|"Pulled Before Runs"| VM
  CB -->|"Auto-Deploy (if UI_ENABLED)"| UI
```

---

## 5-Minute Local Quickstart

> **Prerequisites:** Node.js **`>= 22.13.0`** (Node 24 LTS recommended; uses built-in `node:sqlite` with zero native C++ addons).

```bash
# 1. Initialize local config files from templates
npm run agent:init

# 2. Verify Node SQLite, subscription CLI auth, and local storage
npm run agent:doctor

# 3. Run an offline end-to-end smoke test first (uses deterministic mock CLI)
AGENT_CLI=mock npm run agent:run

# 4. Run with your real local Claude or Codex subscription
AGENT_CLI=claude npm run agent:run
# or:
AGENT_CLI=codex npm run agent:run

# 5. Launch the optional dashboard & JSON API locally on http://127.0.0.1:8080
npm run agent:serve
```

---

## Migrating Your Local Agent to the Cloud

1. **Port your agent logic** (or ask Claude Code / Codex to do it for you—see [`docs/MIGRATING.md`](docs/MIGRATING.md)):
   - **Folder / skill / MCP agent?** Copy your files into [`agent/workspace/`](agent/workspace/) and set `AGENT_MODE="workspace"` (or `"hybrid"`).
   - **Data pipeline / triage agent?** Customize [`src/agent/collector.ts`](src/agent/collector.ts) and [`agent/RUBRIC.md`](agent/RUBRIC.md) with `AGENT_MODE="pipeline"` (or `"hybrid"`).
2. **Edit [`agent.config.env`](agent.config.env.example)** with your `AGENT_SLUG`, `AGENT_CLI`, `GCP_PROJECT_ID`, and `GITHUB_REPO`.
3. **Provision GCP in one command:**
   ```bash
   ./deploy/provision-gcp.sh
   # Or headless runner VM only (no Cloud Run UI):
   ./deploy/provision-gcp.sh --no-ui
   ```
4. **Authenticate your subscription once on the Runner VM** (device-auth for Codex, or `claude setup-token` / `claude auth login` for Claude Code—full commands printed at the end of `provision-gcp.sh`).

---

## Documentation Index

| Guide | What It Covers |
|---|---|
| [`docs/MIGRATING.md`](docs/MIGRATING.md) | Step-by-step guide (plus AI copy-paste prompt) to migrate an existing local Claude or Codex agent into this starter. |
| [`docs/GCP_OPERATIONS.md`](docs/GCP_OPERATIONS.md) | Complete GCP resource inventory, least-privilege IAM, `tmpfs` secrets, headless CLI auth/re-auth, IAP user access, Cloudflare custom domains, and SQLite backup restores. |
| [`docs/UI_DEPLOYMENT.md`](docs/UI_DEPLOYMENT.md) | Running with no UI, deploying on GCP Cloud Run + IAP, hosting on Fly/Render/Railway via S3/R2, or connecting an external Vercel/Next.js UI. |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Technical deep dive into subscription-only safety, prompt-injection sandboxing, SHA-256 step caching, concurrency-safe UI annotations, and `HOLD.md` publication gates. |
| [`CLAUDE.md`](CLAUDE.md) / [`AGENTS.md`](AGENTS.md) | Built-in instructions so Claude Code and Codex can automatically migrate your existing local agent into this repo. |

---

## CLI Reference

| Command | Description |
|---|---|
| `npm run agent:init` | Creates `agent.config.env` and `.env` from example templates without overwriting existing files. |
| `npm run agent:doctor` | Verifies Node `node:sqlite`, `claude`/`codex` subscription login, API-key isolation, and storage connectivity. |
| `npm run agent:run` | Runs the full pipeline (`sync` -> `collect` -> `evaluate` -> `workspace` -> `gates` -> `publish`). Supports `--cli`, `--mode`, `--dry-run`. |
| `npm run agent:serve` | Starts the stateless HTTP dashboard and JSON API server (`/`, `/items`, `/api/status`, `/api/runs`, `/healthz`). |
| `npm run agent:watch` | Polls `status/trigger.json` in object storage and launches runs when triggered from the UI or CLI. |
| `node dist/cli.js trigger` | Queues an immediate on-demand run request in object storage. |

---

## Repository Structure

```text
.
├── .github/workflows/
│   ├── ci.yml                     # Typecheck, tests, shell validation, and Docker build check
│   └── deploy.yml                 # Keyless OIDC WIF -> Cloud Build -> optional Cloud Run rollout
├── agent/
│   ├── RUBRIC.md                  # Domain rules for structured batch evaluation steps
│   ├── sample-signals.json        # Sample input items for out-of-the-box local testing
│   └── workspace/                 # Drop-in home for CLAUDE.md, AGENTS.md, skills, MCPs & scripts
├── deploy/
│   ├── provision-gcp.sh           # Idempotent one-command GCP setup (VM, GCS, WIF, IAM, optional UI)
│   ├── setup-runner-vm.sh         # Debian 12 VM bootstrap (4 GB swap, Node 24, claude + codex, systemd)
│   └── run-agent-vm.sh            # tmpfs secret fetch, binary refresh, flock & autonomous execution
├── docs/
│   ├── ARCHITECTURE.md            # Security, caching, SQLite concurrency & gate design
│   ├── GCP_OPERATIONS.md          # Cloud infrastructure & Day-2 operations runbook
│   ├── MIGRATING.md               # Laptop-to-cloud agent migration guide
│   └── UI_DEPLOYMENT.md           # Deploying the optional UI on GCP, S3/R2 hosts, or disabling it
├── src/
│   ├── cli.ts                     # CLI entrypoint (init, doctor, run, serve, trigger, watch-trigger)
│   ├── config.ts                  # Typed environment & agent.config.env loader
│   ├── agent/                     # Signal collector, pipeline orchestrator & standalone HTML renderer
│   ├── cli-runner/                # Headless claude/codex/agy executor, schema validator & retry engine
│   ├── security/                  # Secret redaction & outbound publication gate scanner
│   ├── server/                    # IAP / Cloudflare / Token auth & portable HTTP UI + JSON API
│   └── storage/                   # Embedded node:sqlite store + Local, GCS & AWS SigV4 S3/R2 adapters
└── tests/                         # Unit & integration tests (redaction, SQLite sync, pipeline, UI)
```
