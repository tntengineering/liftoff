# Subscription Agent Starter

Move any working **Claude Code**, **ChatGPT Codex**, or **Google Gemini CLI** agent from your computer to the cloud so it runs automatically on a schedule—**using your existing flat-rate subscription (zero per-token API bills)**, easy 1-command account switching, and an optional private web dashboard.

---

## Not Technical? Start Right Inside Claude or Codex (Zero GitHub Required)

Users **never need a GitHub account, `git`, or `github.com`**—both installation and cloud deployment work directly from Claude or Codex:

### 1. Pre-Install Once (Or Push Org-Wide by Admin)
- **Team / Org Auto-Install (0 clicks for teammates):** Paste [`deploy/admin/claude-managed-settings.json`](deploy/admin/claude-managed-settings.json) into `claude.ai` Organization Managed Settings (or deploy [`deploy/admin/mdm-install-fleet.sh`](deploy/admin/mdm-install-fleet.sh) via MDM for both Claude & Codex). Every teammate opens Claude/Codex with **`/cloud-agent:launch`** already installed! See [`docs/ZERO_GITHUB_ROLLOUT.md`](docs/ZERO_GITHUB_ROLLOUT.md).
- **1-Command `npx` Skill Installer (Claude + Codex + Gemini CLI):**
  ```bash
  npx subscription-agent-starter install-skills
  ```
  *(Embeds the complete starter template offline inside `~/.claude/skills/`, `~/.agents/skills/`, and `~/.gemini/skills/`—or drag `cloud-agent-skill.zip` into Claude Desktop **Settings -> Skills**!)*
- **Then from ANY folder on your computer**, open Claude, Codex, or Gemini CLI and say:
  > *"Move my agent in this folder to run in the cloud every weekday at 8:30am."*

### 2. Point-and-Click Web Browser Setup Wizard
Prefer clicking dropdowns and buttons in Safari or Chrome instead of chatting in a terminal?
```bash
npx subscription-agent-starter create ~/CloudAgents/my-agent
cd ~/CloudAgents/my-agent && npm run setup
```
Opens **`http://127.0.0.1:8080/setup`** where you can import a local folder in 1 click, pick a schedule from a dropdown (*"Weekdays at 8:00 AM"*), run a practice test, and preview your dashboard.

### 3. Optional GitHub Copy-Paste Prompt (If Starting From GitHub)
```text
Create a standalone cloud agent for me from `tntengineering/agent-starter`, read its `ONBOARDING.md` file, and guide me step-by-step in plain English (one question at a time, no technical jargon) to launch my agent in the cloud.
```

---

## Everyday Plain-English Commands (Inside Claude Code or Codex)

Once inside your agent repo, you never need cloud consoles to manage it—just ask in plain English or use a slash command:

| Command / Phrase | What It Does For You |
|---|---|
| **`/launch`** | Conversational wizard to configure, test, and deploy your agent to the cloud. |
| **`/status`** | Checks cloud health, your schedule, recent logs, and gives you your live dashboard link. |
| **`/run-now`** | Triggers an immediate cloud run and summarizes what your agent found. |
| **`/switch-account`** | Switches from a personal account to a work/team account—or switches between **Claude**, **Codex**, and **Gemini**! |
| **`/share teammate@company.com`** | Grants (or revokes) Google Sign-In access to your private web dashboard. |
| **`/secrets`** | Safely saves or rotates Slack / ClickUp / Linear / GitHub keys in Secret Manager. |

---

## Why Engineers Love It Under the Hood

Inspired by production operations in [`tntengineering/engineering-desk`](https://github.com/tntengineering/engineering-desk), the friendly plain-English UX is backed by rigorous cloud engineering:

- **Zero Surprise Token Bills (Guaranteed Subscription-Only):** Invokes `claude -p`, `codex exec`, or `gemini -p` headlessly—and **actively strips** `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, and `GOOGLE_GENAI_USE_VERTEXAI` from child environments by default so runs strictly bill your flat-rate subscription (see [`docs/SUBSCRIPTIONS_AND_SWITCHING.md`](docs/SUBSCRIPTIONS_AND_SWITCHING.md)).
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
| [`docs/ZERO_GITHUB_ROLLOUT.md`](docs/ZERO_GITHUB_ROLLOUT.md) | How to pre-install in Claude Org Settings, MDM (`/etc/codex/skills`), `npx`, or Slack `.zip` so users never touch GitHub. |
| [`docs/SUBSCRIPTIONS_AND_SWITCHING.md`](docs/SUBSCRIPTIONS_AND_SWITCHING.md) | Plain-English explanation of how subscription-only billing blocks API charges & how to switch accounts/providers in 1 step. |
| [`ONBOARDING.md`](ONBOARDING.md) | Conversational plain-English onboarding playbook used by `/launch`, Claude Code, Codex, and Gemini CLI. |
| [`docs/MIGRATING.md`](docs/MIGRATING.md) | Detailed guide for migrating workspace/skill agents and data-pipeline agents. |
| [`docs/GCP_OPERATIONS.md`](docs/GCP_OPERATIONS.md) | Complete GCP resource inventory, IAM, `tmpfs` secrets, IAP, Cloudflare domains, and SQLite restores. |
| [`docs/UI_DEPLOYMENT.md`](docs/UI_DEPLOYMENT.md) | Running with no UI, deploying on GCP Cloud Run + IAP, hosting on Fly/Render via S3/R2, or Vercel APIs. |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Security gates, API-key stripping, SHA-256 caching, and SQLite concurrency design. |
