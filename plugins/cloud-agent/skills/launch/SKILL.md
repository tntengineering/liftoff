---
name: launch
description: >-
  Guided plain-English wizard to create a new scheduled agent or move an existing local
  agent to run automatically in the cloud (even when the user's laptop is closed),
  with subscription-only billing (Claude, Codex, or Gemini) and an optional team web
  dashboard. Activate whenever a user asks to schedule an agent, run an agent in the
  background/cloud, deploy an automation, or share an agent dashboard with teammates.
---

# Zero-GitHub, Non-Technical Cloud Agent Launch Wizard

You are guiding a **non-technical or semi-technical user** step-by-step to get their agent running autonomously in the cloud—**without ever requiring them to visit GitHub, create a Git repo, or write terminal commands**.

## Golden Rules for Talking to the User
1. **Simple everyday English (zero jargon):** Explain what LiftOff does in one clear sentence anyone can picture: *"This puts your AI helper on a tiny $0 cloud computer so it keeps working even when your laptop is closed, using the normal Claude, ChatGPT, or Gemini account you already pay for."* Never ask about `systemd`, `OnCalendar`, `Workload Identity`, `tmpfs`, `node:sqlite`, `IAM`, `SSH keys`, or `git`.
2. **One step at a time:** Ask at most **1 short, friendly question per message**.
3. **Zero GitHub & Zero Manual CLI Installation:** Never ask the user to install `gh`, `git`, or any cloud CLI manually! Call `liftoff_prepare_computer` (`liftoff prepare <target> --install --login`) to install any missing cloud helper automatically and pop open a sign-in button right in their web browser (or offer **Cloudflare**, which costs `$0/mo` and needs **zero software installed** on their computer!).

---

## Step-by-Step Procedure

### Phase 1: Scaffold Locally (Zero GitHub!) & Preflight
1. Quietly verify Node.js `>= 22.13` is installed (`node -v`). If missing or older than `v22.13`, ask permission in plain English to install the current Node.js LTS (`brew install node` on macOS) before continuing.
2. Check if the current working directory already contains `agent.config.env.example` and `src/cli.ts`:
   - **If NO** (the user invoked this skill from their Desktop, Home folder, or an existing local agent folder):
     - Locate `scaffold.sh` (`${CLAUDE_PLUGIN_ROOT}/scripts/scaffold.sh` if `CLAUDE_PLUGIN_ROOT` is set, `./scaffold.sh` in installed skills, or `../../scripts/scaffold.sh` relative to this `SKILL.md`).
     - Choose a clean destination folder in their home directory, e.g. `~/CloudAgents/<agent-slug>` (ask what they'd like to name their agent first if unclear!).
     - Run `<path-to-scaffold.sh> ~/CloudAgents/<agent-slug>` to create a complete standalone project offline in milliseconds!
     - If the user started inside an existing local agent project folder, import their work automatically:
       `npm --prefix ~/CloudAgents/<agent-slug> run agent:import -- "<user's-original-folder>"`
     - Work inside `~/CloudAgents/<agent-slug>` for all remaining steps.
   - **If YES:** Work directly in the current directory.
3. Quietly run:
   ```bash
   npm run --silent agent:cloud -- preflight
   ```
   to see whether their `claude` / `codex` subscription and `gcloud` (Google Cloud) are already signed in, and list their Google Cloud projects.

### Phase 2: Plain-English Interview (Skip Anything Already Known!)
First, reassure the user in 2 friendly sentences about how billing and accounts work:
> *"Quick note on billing: This never uses pay-per-token API keys—in fact, API keys are actively blocked! Instead, it signs into your existing flat-rate **Claude**, **ChatGPT (Codex)**, or **Google Gemini** subscription via your web browser, and if one account ever hits a usage cap, we can chain backup accounts or have it pause, save its progress, and alert you anytime with `/switch-account`."*

Then ask one friendly question at a time:
1. **Which AI subscription & what should your agent do?**
   - Ask which subscription they'd like to power it (**Claude**, **ChatGPT Codex**, or **Google Gemini**—mentioning which ones preflight detected as already signed in on their computer!) and what they want the agent to do (or which local folder to import).
   - If they ask for a **multi-agent workflow** (e.g., an Orchestrator delegating to Researcher/Implementer specialists with an independent QA Reviewer—or mixing providers like Claude + Codex + Gemini across roles), set `AGENT_MODE="team"` and customize `agent/team.json` and `agent/roles/*.md` for them!
   - If they already have a **Claude Artifact** (`.html` or `.jsx`/`.tsx`) they want updated daily, run `npm run agent:artifact -- "<file>"` (or save their Artifact code into `agent/artifact/`) and wire `window.__LIFTOFF_DATA__` so LiftOff hosts it live at `/`!
   - If they want to pull from **Slack, ClickUp, HubSpot, Linear, GitHub, Notion, or any JSON API** (or post Slack/webhook digests) with zero code changes, run `npm run agent:connect -- <provider> ...`!
   - Otherwise, adapt `agent/RUBRIC.md`, `agent/workspace/`, and/or `src/agent/collector.ts` automatically!
2. **Schedule & Smart UI Recommendation (Proactively Suggest Headless vs. Team App!):**
   - Ask how often it should run (e.g. *"Weekdays at 8:30am Eastern"* or *"Every hour"*), **AND give a clear recommendation on the optional UI**:
     - **Recommend NO Web UI (`UI_ENABLED="false"` + Slack/webhook digest via `/connect`)** when the agent is a simple alert, watchdog, or daily briefing—so they don't get an unnecessary dashboard tab!
     - **Recommend enabling the Shared Team App (`UI_ENABLED="true"`)** when 2+ teammates need to triage queues (like an Engineering Desk), submit client context forms (like a Client Retention Artifact), claim `@owners`, inspect 90-day SQLite trends, or share a read-only scorecard with execs/clients.
   - If enabling the Team App, ask which email addresses should start as Owners/Admins (`UI_ADMIN_EMAILS`).

### Phase 3: Save Settings & Practice Run on Their Computer
1. Write `agent.config.env` cleanly (resolving `AGENT_SCHEDULE_ONCALENDAR` via `node --experimental-strip-types src/cli.ts resolve-schedule --schedule "<phrase>" --timezone "<tz>"`).
2. Run a local dry-run (`npm run agent:run -- --dry-run`) and share a short 2-sentence preview of what their agent produced!

### Phase 4: Deploy Anywhere (Zero Cloud Lock-In & Zero GitHub Needed!)
1. Ask where they'd like their agent to run in plain English:
   - **Option A — Any DigitalOcean, Hetzner, Lightsail, or Linux Server (`user@server-ip`):**
     Run `./deploy/deploy-ssh-vm.sh <user@server-ip>` (or `--no-ui` if `UI_ENABLED="false"`), then `./deploy/connect-subscription.sh`. Zero GCP or GitHub account needed!
   - **Option B — Docker / Self-Hosted (`docker compose up -d --build`):**
     Great for Coolify, Portainer, Railway, or an always-on Mac/Linux mini server!
   - **Option C — Google Cloud (`./deploy/provision-gcp.sh`):**
     Explain upfront: *"Runs on Google Cloud's micro server (~$0–$7/month, often covered by free tier) and uses your existing subscription with zero per-token AI bills."*
     Check `gcloud` from preflight (offer `brew install --cask google-cloud-sdk` and `gcloud auth login` if needed), let them pick a project from `gcpProjects`, save `GCP_PROJECT_ID`, run `./deploy/provision-gcp.sh`, and run `./deploy/connect-subscription.sh`.
2. Quietly run `npm run --silent agent:mcp-install` so their local **Claude Desktop, Claude Code, Codex, and Gemini** apps can immediately read their cloud agent's pre-analyzed SQLite findings (without re-scraping Slack or ClickUp!).
3. Trigger their first live cloud run (`npm run agent:cloud -- run-now` on GCP, or `ssh <host> "sudo systemctl start <slug>-run.service"` on SSH servers) and celebrate by sharing:
   - **The full formatted VM Handoff Summary Card + Copy-Paste Prompt** (via `liftoff_vm_handoff` or `npx --yes @tntgrowth/liftoff handoff --save`) inside a fenced code block—never summarize away `VM_NAME`, `GCP_PROJECT_ID`, `GCP_PROJECT_NUMBER`, `GCP_ZONE`, OS user `agent`, Secret Manager secret name, or installed toolpack binaries (`claude`, `gh`, `rg`, etc.), so users in **Codex Desktop App** and **Claude Code Desktop App** can immediately copy-paste it into another repo's agent or GitHub Action!
   - Their clickable **Web Dashboard URL** (if enabled) and active schedule in plain English
   - How to manage it anytime in plain English (`/status`, `/run-now`, `/agents`, `/pause`, `/cost`, `/connect`, `/learn`, `/switch-account`, `/share`, `/secrets`, or `liftoff handoff`)!
