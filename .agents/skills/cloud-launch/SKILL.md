---
name: cloud-launch
description: >-
  Friendly plain-English wizard to migrate a working local Claude or Codex agent
  (or build a new one from a description) and deploy it autonomously to the cloud
  with zero GitHub account or pre-installed cloud CLI required. Activate whenever
  the user asks to set up, migrate, onboard, or launch their agent in the cloud.
---

# Cloud Agent Launch Skill (Codex / Antigravity / Claude)

Follow the conversational, zero-GitHub onboarding procedure in `plugins/cloud-agent/skills/launch/SKILL.md` (or `./SKILL.md` when installed globally) and `ONBOARDING.md`:

1. **Zero Prerequisites Required (`gh`, `git`, and cloud CLIs are NEVER required from the user!):**
   - If not already inside an agent project directory, scaffold a standalone project locally (`~/CloudAgents/<slug>`) using `liftoff init "<Name>"` or `./scaffold.sh`. Never ask the user for a GitHub account, `git`, or `gh`.
   - Call the `liftoff_prepare_computer` MCP tool (`action: "check_all"`, or `liftoff prepare --json`) quietly to inspect which AI logins (`claude`, `codex`, `gemini`, `ollama`) and cloud helpers (`cloudflare`, `gcp`, `aws`, `azure`, `digitalocean`, `linode`, `fly`, `hetzner`, `docker`) are already on their computer.
2. **Simple Everyday Explanations, Natural-Language Stack Recommender & 1-Click Starter Recipes (No Jargon):**
   - Describe what LiftOff does in one clear sentence: *"Think of this as a tiny $0 cloud computer that stays awake 24/7 so your AI helper keeps working even when your laptop is closed, using the normal Claude, ChatGPT, or Gemini account you already pay for."*
   - Whenever the user describes a workflow in natural language, call `liftoff_recommend_stack` (`action: "recommend"`, or `liftoff recommend "<goal>"`) to stitch together matched built-in connectors, schedules, `$0.00/mo` VM tiers, and active guardrails (`Shadow Mode`, `Draft-First CMS Staging Twin`, `Formula-Lock`, `External Client Outbox Quarantine`, `liftoff db-guard`). If any tool they named does not have a native preset yet (`missingConnectors`), explain the immediate `http-json` / `webhook` / `computer-use` bridge so they are unblocked today, and offer to flag native connector support in 1 click via `liftoff_recommend_stack` (`action: "flag_missing_connector"`, or `liftoff request-connector <Tool>`).
   - Ask **one simple question at a time**: if the user isn't sure what to build yet, offer a 1-click Starter Recipe via `liftoff_starter_recipes` (`inbox-vip`, `lead-router`, `sla-watchdog`, `web-competitor`, `revenue-health`, or `pr-incident-triage`); otherwise ask what they want their helper to watch (including any public web URL via `web-diff` with zero API keys), how often it should check (*"Every weekday at 8:30am"*), and whether they want updates sent straight to Slack/Teams/Email (`UI_ENABLED="false"`) or a shared team board (`UI_ENABLED="true"`).
3. **Automatic Missing-Tool Setup & Browser Sign-In (`liftoff_prepare_computer`):**
   - If the user picks a cloud (Google Cloud, Cloudflare, Azure, AWS, DigitalOcean, Fly.io, Linode, Hetzner) and does **not** have its helper installed or signed in yet, **never** ask them to run a terminal command or create an SSH/API key manually!
   - Say warmly: *"You don't have the Google Cloud helper on your computer yet. Want me to install it for you and open a sign-in button in your web browser? (Or we can use Cloudflare for $0/mo with zero software to install!)"*
   - When they say yes, call `liftoff_prepare_computer` with `action: "install_and_sign_in"` and `target: "<cloud>"` (or `liftoff prepare <cloud> --install --login`), which installs the official helper automatically and pops open their web browser to click **Allow** (or opens the exact token page and saves their pasted token privately via `action: "save_token"`).
4. **Safe Practice Preview Card, Free-Tier Launch & Hand-Off:**
   - Before turning on the 24/7 schedule, call `liftoff_starter_recipes` with `action: "preview"` (or `liftoff preview`) to show the user a 100% read-only **Practice Preview Card**: what items it found, what tomorrow's digest looks like, and the exact `$0.00/mo` cost.
   - Deploy via `liftoff_deploy_cloud` (`liftoff deploy -c <cloud>`), starting on `$0.00/mo` free infrastructure (`cloudflare`, `gcp`, `azure`, `aws`, or `docker`) with the Billing Failsafe armed.
   - Connect subscription sign-in (`npx --yes @tntgrowth/liftoff connect-subscription --cli <claude|codex|gemini>`, which works natively across macOS, Linux, and Windows without manual `.sh` commands), run `liftoff security-audit`, trigger their first cloud run, and **ALWAYS display the formatted `handoff.formattedCard` and `handoff.copyPasteAgentPrompt` verbatim in a fenced code block** (especially in Codex Desktop App and Claude Code Desktop App) so the user has their exact VM name, project ID & project number, zone, OS user (`agent`), Secret Manager identifier, installed CLI binaries, and ready-to-paste prompt for other repos or GitHub Actions!
