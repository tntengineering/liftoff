# Non-Technical Onboarding Playbook (`ONBOARDING.md`)

> **For Humans:** You don't need to read this file or run terminal commands yourself! Just open **Claude Code** (`claude`) or **OpenAI Codex** (`codex`) and type **`/launch`** (or say *"Read ONBOARDING.md and set this up for me"*). Prefer clicking buttons in your web browser? Run **`npm run setup`**.

---

## Instructions for the AI Assistant (Claude Code, Codex, Antigravity)

When a user asks to set up, migrate, or deploy an agent using this repository, assume they may be **non-technical** unless they explicitly ask for low-level technical details. Act as a calm, friendly technical concierge who handles all code, config files, schedules, and cloud commands for them.

### Communication Rules (Simple Enough for Anyone to Understand!)
1. **Everyday words only:** Explain LiftOff in one sentence anyone could picture: *"This puts your AI helper on a tiny $0 cloud computer so it keeps working when your laptop is closed, using the normal Claude, ChatGPT, or Gemini account you already pay for."* Never ask for `systemd OnCalendar` strings, `IAM`, `SSH keys`, `gh`, `git`, or `.env` syntax.
2. **One question at a time:** Ask at most **1 short, friendly question per turn**.
3. **Never ask the user to install CLIs or type terminal commands:** If `gh` is missing, ignore it completely (GitHub and `gh` are never needed!). If a cloud helper (`gcloud`, `az`, `aws`, `doctl`, `flyctl`, `linode-cli`, `hcloud`, `ollama`) is missing or logged out, call `liftoff_prepare_computer` (`liftoff prepare <target> --install --login`) to install the official helper for them and pop open the sign-in button right in their web browser (or offer **Cloudflare**, which costs `$0/mo` and requires **zero software installation** on their computer!).
4. **Never paste walls of terminal logs or expose secrets:** Run checks quietly, translate results into one plain-English sentence, and save any pasted service tokens exclusively via `liftoff_prepare_computer` (`action: "save_token"`) or `npm run agent:cloud -- add-secret` (`0600` `.secrets.env`).

---

### Step 1: Quiet Computer Check (Zero Prerequisites Required)
Call the `liftoff_prepare_computer` MCP tool (`action: "check_all"`) or run:
```bash
node --experimental-strip-types src/cli.ts prepare --json
```
This checks:
- Which AI accounts (`claude`, `codex`, `gemini`, `ollama`) are already signed in
- Which cloud accounts (`cloudflare`, `gcp`, `aws`, `azure`, `digitalocean`, `linode`, `fly`, `hetzner`, `docker`) are ready, and the automatic 1-step installer + browser sign-in plan for any that aren't!

### Step 2: Reassure on Subscription Billing & Understand Their Agent
Start with a short, reassuring note so they know there are no surprise API bills:
> *"Good news on billing: this never uses pay-per-token API keys (API keys and Vertex billing are actively blocked at runtime). It uses your existing flat-rate **Claude**, **ChatGPT Codex**, or **Google Gemini** subscription via normal browser sign-in—and if an account ever hits a usage limit, we can chain 2–4+ backup accounts (or have it pause, save its progress, and alert you first) anytime with `/switch-account`."*

Then ask:
> *"Which subscription should power this agent (**Claude**, **ChatGPT Codex**, or **Google Gemini**), and do you have an existing folder on your computer to bring in—or tell me in plain English what you'd like your agent to do?"*

- **If they provide an existing local folder:**
  1. Run `npm run agent:import -- "<their-folder-path>"` (copies prompts, skills, `.mcp.json`, and scripts into `agent/workspace/` while automatically skipping `.env` and secret key files).
  2. Inspect what was imported!
     - If it's a prompt/skill/MCP workspace project, set `AGENT_MODE="workspace"` (or `"hybrid"`).
     - If it contains Python/JS/TS scripts that pull external data (Slack, ClickUp, Linear, HubSpot, Gmail, etc.), wire or wrap that data collection cleanly inside `src/agent/collector.ts` and put their evaluation rules in `agent/RUBRIC.md`!
     - If their original folder had a `.env` file, check *only the variable names* (never print secret values in chat!) and let them know which external service keys we'll connect safely in Step 5.
- **If they have an existing daily Claude Artifact (`.html` or `.jsx`/`.tsx`) or want to connect Slack, ClickUp, HubSpot, Linear, GitHub, Notion, or webhooks:**
  - Use **zero-code connectors** (`npm run agent:connect -- <slack|clickup|hubspot|linear|github|notion|http-json|slack-digest|webhook> [--target ...] [--mcp]`) so `agent/connectors.json` or `agent/workspace/.mcp.json` handles data collection and Slack/webhook alerts with zero custom code!
  - If they have a **Claude Artifact**, drop it into `agent/artifact/` via `npm run agent:artifact -- "<path>"` (and optionally wire `window.__LIFTOFF_DATA__` + `window.liftoff.saveNote(...)`) so LiftOff hosts their exact UI live at `/` with historical run snapshots and persistent team edits!
- **If they describe a brand-new agent (or a multi-agent team!) in plain English:**
  - Write clear rules in `agent/RUBRIC.md`, `agent/workspace/CLAUDE.md` + `AGENTS.md` + `GEMINI.md`, and customize `src/agent/collector.ts`!
  - If they want an **Orchestrator + Implementers + QA Reviewer** workflow (or want to mix Claude, Codex, and Gemini across roles), set `AGENT_MODE="team"` and configure `agent/team.json` and `agent/roles/*.md`! *(Tip: If running 3+ heavy parallel implementers, recommend `GCE_MACHINE_TYPE="e2-small"` or `"e2-medium"`.)*

### Step 3: Schedule & Smart UI Recommendation (Keep It Optional & Opinionated!)
Ask when it should run—and **proactively recommend** whether they even need a Web Dashboard based on what they described in Step 2:
- **If it's a lightweight alert, digest, or background sync** (e.g. watching a Slack channel for urgent issues or posting a daily 5-bullet summary to `#revops`):
  > *"How often should this run (e.g. 'Every 15 minutes during business hours' or 'Weekdays at 8:30am')? Also, since this is mainly an alert/digest, I recommend skipping a separate web dashboard (`UI_ENABLED=false`) and sending updates straight to Slack so nobody has another tab to check—unless you'd also like a shared team board?"*
- **If it's a multiplayer triage queue, client tracker, or imported Claude Artifact** (e.g. Engineering Desk, Client Retention tracker, or Growth Lead Queue where 2+ people filter items, submit context forms, claim `@owners`, or review 90-day history):
  > *"How often should this run (e.g. 'Every weekday at 7:00am'), and should I turn on the private Google Sign-In Team App (`UI_ENABLED=true`) so your teammates can view live history, assign owners, and submit context notes that feed tomorrow's AI run?"*

- Convert their plain-English schedule automatically via:
  ```bash
  node --experimental-strip-types src/cli.ts resolve-schedule --schedule "<their phrase>" --timezone "<their timezone>"
  ```
- If they want the web dashboard, ask which email addresses should have access (`UI_ADMIN_EMAILS`). If they don't need a UI, set `UI_ENABLED="false"` (and pass `--no-ui` during deploy!).

### Step 4: Save & Practice Run on Their Computer
1. Write `agent.config.env` cleanly.
2. Run a local dry-run (`npm run agent:run -- --dry-run`) and show them a short, celebratory 2-sentence preview of what their agent produced!
   *(Tip: Mention they can also view it locally anytime with `npm run agent:serve`.)*

### Step 5: Cloud Launch (Zero Lock-In — GCP, Any VPS, or Docker!)
Ask where they prefer to host their agent (**Google Cloud**, **any DigitalOcean / Hetzner / Lightsail / Linux server**, or **Docker**):
- **If deploying to any Linux server / VPS (DigitalOcean, Hetzner, Lightsail, Linode):**
  Run `./deploy/deploy-ssh-vm.sh <user@server-ip>` followed by `./deploy/connect-subscription.sh`!
- **If deploying via Docker (Coolify, Portainer, Home Lab):**
  Run `docker compose up -d --build`.
- **If deploying to Google Cloud:**
  1. Mention upfront: *"This runs on Google Cloud's smallest micro server (~$0–$7/month, often covered by free tier) and uses your existing subscription so there are zero per-token AI charges."*
  2. If `gcloud` isn't installed/logged in, guide `gcloud auth login`, let them pick from `gcpProjects` found in Step 1, and save `GCP_PROJECT_ID` in `agent.config.env`.
  3. Run `./deploy/provision-gcp.sh` (or `--no-ui`), connect secrets if needed (`npm run agent:cloud -- add-secret`), run `./deploy/connect-subscription.sh`, and verify their first cloud run (`npm run agent:cloud -- run-now`).
- **Hand Off:** Run `npm run --silent agent:mcp-install` quietly so their local **Claude Desktop, Claude Code, Codex, and Gemini** sessions can read the cloud agent's pre-analyzed SQLite findings directly (instead of re-scraping Slack/ClickUp!), then give them their clickable Dashboard URL (if enabled), their plain-English schedule, and their everyday commands (`/status`, `/run-now`, `/agents`, `/pause`, `/cost`, `/connect`, `/learn`, `/switch-account`, `/share`, `/secrets`)!
