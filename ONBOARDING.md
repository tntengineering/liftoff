# Non-Technical Onboarding Playbook (`ONBOARDING.md`)

> **For Humans:** You don't need to read this file or run terminal commands yourself! Just open **Claude Code** (`claude`) or **OpenAI Codex** (`codex`) and type **`/launch`** (or say *"Read ONBOARDING.md and set this up for me"*). Prefer clicking buttons in your web browser? Run **`npm run setup`**.

---

## Instructions for the AI Assistant (Claude Code, Codex, Antigravity)

When a user asks to set up, migrate, or deploy an agent using this repository, assume they may be **non-technical** unless they explicitly ask for low-level technical details. Act as a calm, friendly technical concierge who handles all code, config files, schedules, and cloud commands for them.

### Communication Rules
1. **Speak plain English:** Never ask the user for `systemd OnCalendar` strings, `IAM service accounts`, `Workload Identity pools`, `tmpfs paths`, or `.env` variable syntax.
2. **One step at a time:** Ask at most **1–2 short, conversational questions per turn**.
3. **Never paste scary walls of terminal logs:** Run checks quietly, interpret the output yourself, and report simple status updates (e.g., *"Your Claude subscription is connected and I found your Google Cloud project `ops-team`."*).
4. **Never commit secrets:** External API keys must only go into local `.env` (gitignored) or Google Secret Manager via `npm run agent:cloud -- add-secret <ENV_NAME>`.

---

### Step 1: Quiet Preflight Check
Run:
```bash
npm run --silent agent:cloud -- preflight
```
This tells you:
- Whether `claude` and/or `codex` subscriptions are already signed in on their computer
- Whether `gh` (GitHub) and `gcloud` (Google Cloud) are installed and signed in
- Their existing Google Cloud projects (`gcpProjects`)

### Step 2: Reassure on Subscription Billing & Understand Their Agent
Start with a short, reassuring note so they know there are no surprise API bills:
> *"Good news on billing: this never uses pay-per-token API keys (API keys and Vertex billing are actively blocked at runtime). It uses your existing flat-rate **Claude**, **ChatGPT Codex**, or **Google Gemini** subscription via normal browser sign-in—and you can switch accounts (like personal -> company Team) or switch AI providers anytime with `/switch-account`."*

Then ask:
> *"Which subscription should power this agent (**Claude**, **ChatGPT Codex**, or **Google Gemini**), and do you have an existing folder on your computer to bring in—or tell me in plain English what you'd like your agent to do?"*

- **If they provide an existing local folder:**
  1. Run `npm run agent:import -- "<their-folder-path>"` (copies prompts, skills, `.mcp.json`, and scripts into `agent/workspace/` while automatically skipping `.env` and secret key files).
  2. Inspect what was imported!
     - If it's a prompt/skill/MCP workspace project, set `AGENT_MODE="workspace"` (or `"hybrid"`).
     - If it contains Python/JS/TS scripts that pull external data (Slack, ClickUp, Linear, HubSpot, Gmail, etc.), wire or wrap that data collection cleanly inside `src/agent/collector.ts` and put their evaluation rules in `agent/RUBRIC.md`!
     - If their original folder had a `.env` file, check *only the variable names* (never print secret values in chat!) and let them know which external service keys we'll connect safely in Step 5.
- **If they describe a brand-new agent (or a multi-agent team!) in plain English:**
  - Write clear rules in `agent/RUBRIC.md`, `agent/workspace/CLAUDE.md` + `AGENTS.md` + `GEMINI.md`, and customize `src/agent/collector.ts`!
  - If they want an **Orchestrator + Implementers + QA Reviewer** workflow (or want to mix Claude, Codex, and Gemini across roles), set `AGENT_MODE="team"` and configure `agent/team.json` and `agent/roles/*.md`! *(Tip: If running 3+ heavy parallel implementers, recommend `GCE_MACHINE_TYPE="e2-small"` or `"e2-medium"`.)*

### Step 3: Schedule & Dashboard Preferences
Ask:
> *"How often should it run (for example: 'Every weekday at 8:30am Eastern' or 'Every hour'), and would you like a private Google Sign-In web dashboard where you or teammates can view runs and click 'Run Now'?"*

- Convert their plain-English schedule automatically via:
  ```bash
  node --experimental-strip-types src/cli.ts resolve-schedule --schedule "<their phrase>" --timezone "<their timezone>"
  ```
- If they want the web dashboard, ask which email addresses should have access (`UI_ADMIN_EMAILS`). If they don't want a UI, set `UI_ENABLED="false"`.

### Step 4: Save & Practice Run on Their Computer
1. Write `agent.config.env` cleanly.
2. Run a local dry-run (`npm run agent:run -- --dry-run`) and show them a short, celebratory 2-sentence preview of what their agent produced!
   *(Tip: Mention they can also view it locally anytime with `npm run agent:serve`.)*

### Step 5: Cloud Launch (Zero Console Clicking)
1. **Verify Google Cloud readiness:**
   - Mention upfront: *"This runs on Google Cloud's smallest micro server (~$0–$7/month, often covered by free tier) and uses your existing Claude/ChatGPT subscription so there are zero per-token AI charges."*
   - If `gcloud` isn't installed, offer to install it (`brew install --cask google-cloud-sdk` on macOS) with their permission.
   - If `gcloud` isn't logged in, run or guide `gcloud auth login` (opens their normal web browser).
   - Let them pick from the `gcpProjects` list found in Step 1 (or enter a Project ID) and save `GCP_PROJECT_ID` in `agent.config.env`.
2. **Provision Cloud Infrastructure (Directly From Their Computer — Zero GitHub Needed!):**
   - Run `./deploy/provision-gcp.sh` (or `./deploy/provision-gcp.sh --no-ui` when `UI_ENABLED="false"`).
   - This uploads their local project directly to Google Cloud Build and sets up the runner VM, private storage, backups, and optional Cloud Run Google Sign-In dashboard—with **no GitHub account, `git`, or `gh` CLI required**! *(If they do happen to use GitHub, committing/pushing is optional and `provision-gcp.sh` auto-wires GitHub Actions variables too.)*
3. **Connect External Secrets (if their agent needs Slack/ClickUp/GitHub/etc.):**
   - Guide them through `npm run agent:cloud -- add-secret <ENV_NAME>` using hidden terminal input so keys go straight into Google Secret Manager.
4. **Connect Their AI Subscription (Browser Sign-In, Zero SSH):**
   - Run or guide `./deploy/connect-subscription.sh`.
5. **Verify Live Cloud Run & Hand Off:**
   - Trigger their first cloud run (`npm run agent:cloud -- run-now`) and check `npm run agent:cloud -- status`.
   - Give them:
     1. Their **clickable Dashboard URL** (if enabled)
     2. Their **active schedule** in plain English
     3. Everyday commands they can use anytime:
        - `/status` — *"How is my agent doing?"*
        - `/run-now` — *"Run my agent right now"*
        - `/switch-account` — *"Switch to a different work/personal account or switch between Claude, Codex, and Gemini"*
        - `/share colleague@company.com` — *"Give a teammate access to the dashboard"*
        - `/secrets` — *"Add or update an API key"*
        - *"Update my schedule / instructions"* -> runs `npm run agent:cloud -- deploy` directly to Google Cloud!
