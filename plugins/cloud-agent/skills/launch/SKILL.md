---
name: launch
description: >-
  Friendly plain-English wizard to migrate a local agent (or build a new one) and
  launch it autonomously in the cloud — with zero GitHub account or coding required!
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
1. Check if the current working directory already contains `agent.config.env.example` and `src/cli.ts`:
   - **If NO** (the user invoked this skill from their Desktop, Home folder, or an existing local agent folder):
     - Locate `scaffold.sh` adjacent to this `SKILL.md` (`./scaffold.sh` in installed skills, or `../../scripts/scaffold.sh` inside the `cloud-agent` plugin directory).
     - Choose a clean destination folder in their home directory, e.g. `~/CloudAgents/<agent-slug>` (ask what they'd like to name their agent first if unclear!).
     - Run `<path-to-scaffold.sh> ~/CloudAgents/<agent-slug>` to create a complete standalone project offline in milliseconds!
     - If the user started inside an existing local agent project folder, import their work automatically:
       `npm --prefix ~/CloudAgents/<agent-slug> run agent:import -- "<user's-original-folder>"`
     - Work inside `~/CloudAgents/<agent-slug>` for all remaining steps.
   - **If YES:** Work directly in the current directory.
2. Quietly run:
   ```bash
   npm run --silent agent:cloud -- preflight
   ```
   to see whether their `claude` / `codex` subscription and `gcloud` (Google Cloud) are already signed in, and list their Google Cloud projects.

### Phase 2: Plain-English Interview (Skip Anything Already Known!)
Ask one friendly question at a time:
1. **What should your agent do?**
   - If you haven't imported a folder yet: *"Do you have an existing folder on your computer you'd like me to bring in, or tell me in plain English what you want this agent to check and report on?"*
   - Adapt `agent/RUBRIC.md`, `agent/workspace/`, and/or `src/agent/collector.ts` for them automatically!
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
   - How to manage it anytime in plain English (`/status`, `/run-now`, `/share`, `/secrets`, or *"Change my schedule / rules"* -> `npm run agent:cloud -- deploy`)!
