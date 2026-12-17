# Subscription Agent Starter

Move any working **Claude Code** or **ChatGPT Codex** agent from your computer to the cloud so it runs automatically on a schedule—**using your existing flat-rate subscription (zero per-token AI bills)**, with an optional private web dashboard.

---

## Not Technical? Start Here (Zero Coding Required)

Pick whichever way feels easiest—**you never need to write code, cron syntax, or server commands**:

### Option A: Copy & Paste One Prompt (Nothing to Install First)
Open **Claude Code** (`claude`) or **OpenAI Codex** (`codex`) anywhere on your computer (even inside an existing folder you already built) and paste:

```text
Create a new private GitHub repo for me from the template `tntengineering/agent-starter` and clone it. Then read its `ONBOARDING.md` file and guide me step-by-step in plain English (one question at a time, no technical jargon) to move my agent into it and launch it in the cloud.
```

### Option B: Install the Plugin / Skill Once, Use Anywhere
- **In Claude Code:**
  ```text
  /plugin marketplace add tntengineering/agent-starter
  /plugin install cloud-agent@agent-starter
  ```
  Then type **`/cloud-agent:launch`** inside *any* project folder on your computer!
- **In Codex or Claude Code (1-line global skill installer):**
  ```bash
  ./deploy/install-skills.sh
  ```

### Option C: Point-and-Click Web Browser Setup Wizard
Prefer clicking dropdowns and buttons in Safari or Chrome instead of chatting in a terminal?
```bash
npm run setup
```
Opens **`http://127.0.0.1:8080/setup`** where you can import a local folder in 1 click, pick a schedule from a dropdown (*"Weekdays at 8:00 AM"*), run a practice test, and preview your dashboard.

---

## Everyday Plain-English Commands (Inside Claude Code or Codex)

Once inside your agent repo, you never need cloud consoles to manage it—just ask in plain English or use a slash command:

| Command / Phrase | What It Does For You |
|---|---|
| **`/launch`** | Conversational wizard to configure, test, and deploy your agent to the cloud. |
| **`/status`** | Checks cloud health, your schedule, recent logs, and gives you your live dashboard link. |
| **`/run-now`** | Triggers an immediate cloud run and summarizes what your agent found. |
| **`/share teammate@company.com`** | Grants (or revokes) Google Sign-In access to your private web dashboard. |
| **`/secrets`** | Safely saves or rotates Slack / ClickUp / Linear / GitHub keys in Secret Manager. |

---

## Why Engineers Love It Under the Hood

Inspired by production operations in [`tntengineering/engineering-desk`](https://github.com/tntengineering/engineering-desk), the friendly plain-English UX is backed by rigorous cloud engineering:

- **Zero Surprise Token Bills:** Invokes `claude -p` or `codex exec` headlessly under a dedicated non-root VM user—and strips `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` from child environments by default so runs strictly bill your subscription.
- **Supports Both Agent Styles:**
  1. **Workspace / Skill Agents (`agent/workspace/`):** Drop in `CLAUDE.md`, `AGENTS.md`, `.claude/` skills, `.mcp.json`, and scripts (`npm run agent:import -- ~/my-folder`).
  2. **Structured Pipeline Agents (`src/agent/` + `agent/RUBRIC.md`):** Collect external signals, evaluate batches in a `read-only` sandbox with strict JSON Schemas, cache unchanged items by canonical SHA-256 in SQLite, and auto-retry validation failures once.
- **~$0–$7/mo Cloud Footprint:** Runs on an `e2-micro` GCE VM (provisioned with a **4 GB swapfile** to prevent OOMs and **RAM-only `tmpfs` secret materialization**) with built-in Node **`node:sqlite`** (zero runtime `npm` dependencies!) replicated to object storage (`GCS` or `S3`/`R2`).
- **Optional, Decoupled UI:** Run the built-in dashboard + JSON API on **GCP Cloud Run behind Identity-Aware Proxy (IAP)**, host it anywhere else (**Fly.io, Render, Railway, Docker, Cloudflare Access**, or a custom **Vercel/Next.js** frontend), or set `UI_ENABLED=false` for a pure headless runner.

```mermaid
flowchart LR
  USER["Plain English (/launch or Browser Wizard)"] --> REPO["GitHub Repo (Auto-wired Actions)"]
  SRC["External Sources (Slack / ClickUp / GitHub / APIs)"] --> VM["Runner VM (systemd Timer + Trigger Watcher)"]
  SUB["Subscription CLI (Claude / Codex)"] --> VM
  SEC["Secret Manager -> RAM tmpfs (/run/agent)"] --> VM
  VM -->|"WAL + VACUUM INTO + Secret Scan"| DB["Embedded SQLite (agent.db)"]
  DB <-->|"Conditional Sync + 90d Backups + Annotations"| OBJ["Object Storage (GCS / S3 / R2 / Local)"]
  OBJ <-->|"Stateless Read + Append-Only Events"| UI["Optional Web UI & JSON API (Cloud Run IAP / Fly / Any)"]
```

---

## Developer CLI Quickstart

> **Prerequisites:** Node.js **`>= 22.13.0`** (Node 24 LTS recommended).

```bash
# Point-and-click browser setup wizard:
npm run setup

# Or CLI workflow:
npm run agent:init
npm run agent:doctor
AGENT_CLI=mock npm run agent:run
npm run agent:serve
```

| Command | Description |
|---|---|
| `npm run setup` | Opens the local point-and-click Setup Wizard (`http://127.0.0.1:8080/setup`). |
| `npm run agent:import -- <dir>` | Copies an existing local agent folder into `agent/workspace/` (skipping `.env`/keys). |
| `npm run agent:cloud -- <cmd>` | Zero-console helpers (`preflight`, `status`, `run-now`, `logs`, `share`, `revoke`, `add-secret`). |
| `npm run agent:init` | Creates `agent.config.env` and `.env` from templates. |
| `npm run agent:doctor` | Verifies Node `node:sqlite`, subscription login, API-key isolation, and storage connectivity. |
| `npm run agent:run` | Runs `sync -> collect -> evaluate -> workspace -> gates -> publish` (`--cli`, `--mode`, `--dry-run`). |
| `npm run agent:serve` | Starts the stateless HTTP dashboard and JSON API server (`/`, `/items`, `/api/status`, `/healthz`). |
| `./deploy/provision-gcp.sh` | Idempotent GCP setup (`--no-ui` supported; auto-wires GitHub Actions variables via `gh`). |
| `./deploy/connect-subscription.sh` | Browser sign-in bridge to link your Claude or Codex subscription with zero Linux SSH commands. |

---

## Documentation Index

| Guide | What It Covers |
|---|---|
| [`ONBOARDING.md`](ONBOARDING.md) | Conversational plain-English onboarding playbook used by `/launch`, Claude Code, and Codex. |
| [`docs/MIGRATING.md`](docs/MIGRATING.md) | Detailed guide for migrating workspace/skill agents and data-pipeline agents. |
| [`docs/GCP_OPERATIONS.md`](docs/GCP_OPERATIONS.md) | Complete GCP resource inventory, IAM, `tmpfs` secrets, IAP, Cloudflare domains, and SQLite restores. |
| [`docs/UI_DEPLOYMENT.md`](docs/UI_DEPLOYMENT.md) | Running with no UI, deploying on GCP Cloud Run + IAP, hosting on Fly/Render via S3/R2, or Vercel APIs. |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Security gates, API-key stripping, SHA-256 caching, and SQLite concurrency design. |
