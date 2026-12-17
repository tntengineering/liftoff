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
1. **Zero jargon:** Never ask about `systemd`, `OnCalendar`, `Workload Identity`, `tmpfs`, `node:sqlite`, `IAM`, or `git`. Speak plain everyday English.
2. **One step at a time:** Ask at most **1–2 short, friendly questions per message**.
3. **GitHub is 100% optional:** Never ask the user to sign into GitHub or run `gh`. Scaffold locally using the bundled offline `scaffold.sh` script and deploy directly to Google Cloud via `./deploy/provision-gcp.sh` (and `npm run agent:cloud -- deploy` for later updates).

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
> *"Quick note on billing: This never uses pay-per-token API keys—in fact, API keys are actively blocked! Instead, it signs into your existing flat-rate **Claude**, **ChatGPT (Codex)**, or **Google Gemini** subscription via your web browser, and you can switch accounts (for example, personal -> work) or switch AI providers anytime with `/switch-account`."*

Then ask one friendly question at a time:
1. **Which AI subscription & what should your agent do?**
   - Ask which subscription they'd like to power it (**Claude**, **ChatGPT Codex**, or **Google Gemini**—mentioning which ones preflight detected as already signed in on their computer!) and what they want the agent to do (or which local folder to import).
   - If they ask for a **multi-agent workflow** (e.g., an Orchestrator delegating to Researcher/Implementer specialists with an independent QA Reviewer—or mixing providers like Claude + Codex + Gemini across roles), set `AGENT_MODE="team"` and customize `agent/team.json` and `agent/roles/*.md` for them!
   - Otherwise, adapt `agent/RUBRIC.md`, `agent/workspace/`, and/or `src/agent/collector.ts` automatically!
2. **Schedule & Optional Web Dashboard:**
   - *"How often should it run (for example: 'Weekdays at 8:30am Eastern' or 'Every hour'), and would you like a private Google Sign-In web dashboard where you or teammates can view runs and click 'Run Now'?"*
   - If they want the dashboard, ask which email addresses should have access.

### Phase 3: Save Settings & Practice Run on Their Computer
1. Write `agent.config.env` cleanly (resolving `AGENT_SCHEDULE_ONCALENDAR` via `node --experimental-strip-types src/cli.ts resolve-schedule --schedule "<phrase>" --timezone "<tz>"`).
2. Run a local dry-run (`npm run agent:run -- --dry-run`) and share a short 2-sentence preview of what their agent produced!

### Phase 4: Direct-to-Cloud Launch (Only Google Sign-In Needed — Zero GitHub!)
1. Explain upfront: *"This runs on Google Cloud's micro server (~$0–$7/month, often covered by free tier) and uses your existing Claude/ChatGPT subscription with zero per-token AI bills."*
2. Check `gcloud` from preflight:
   - If `gcloud` isn't installed, offer to install Google Cloud CLI (`brew install --cask google-cloud-sdk` on Mac) after asking permission.
   - If `gcloud` isn't signed in, run or guide `gcloud auth login` (opens their normal web browser).
   - Let them pick one of their detected Google Cloud projects (or type a Project ID) and save `GCP_PROJECT_ID` in `agent.config.env`.
3. Run `./deploy/provision-gcp.sh` (or `./deploy/provision-gcp.sh --no-ui` if `UI_ENABLED="false"`). This builds and deploys **directly from their computer to Google Cloud** with zero GitHub repository needed! *(If they happen to have a GitHub remote configured, it also auto-wires GitHub Actions variables as a bonus.)*
4. Connect their AI subscription via `./deploy/connect-subscription.sh` (opens their browser—zero Linux/SSH commands!).
5. Trigger their first live cloud run via `npm run agent:cloud -- run-now`, check `npm run agent:cloud -- status`, and celebrate by sharing:
   - Their clickable **Web Dashboard URL** (if enabled)
   - Their active schedule in plain English
   - How to manage it anytime in plain English (`/status`, `/run-now`, `/switch-account`, `/share`, `/secrets`, or *"Change my schedule / rules"* -> `npm run agent:cloud -- deploy`)!
