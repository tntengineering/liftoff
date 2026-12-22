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
   - Explain that LiftOff can check a task on a schedule. Start with an example on this computer. A separate host can keep working while the laptop sleeps and may add charges.
   - Use `liftoff_recommend_stack` with `action: "recommend"` or `liftoff recommend "<goal>"` for sources, schedules, hosting and guardrails. If a named service lacks a connector, explain what help the user needs to supply a feed. Offer to request support via `liftoff request-connector <Tool>`.
   - Ask **one simple question at a time**: if the user isn't sure what to build yet, offer a 1-click Starter Recipe via `liftoff_starter_recipes` (`inbox-vip`, `lead-router`, `sla-watchdog`, `web-competitor`, `revenue-health`, or `pr-incident-triage`); otherwise ask what they want their helper to watch (including any public web URL via `web-diff` with zero API keys), how often it should check (*"Every weekday at 8:30am"*), and whether they want updates sent straight to Slack/Teams/Email (`UI_ENABLED="false"`) or a shared team board (`UI_ENABLED="true"`).
3. **Automatic Missing-Tool Setup & Browser Sign-In (`liftoff_prepare_computer`):**
   - If the user picks a cloud (Google Cloud, Cloudflare, Azure, AWS, DigitalOcean, Fly.io, Linode, Hetzner) and does **not** have its helper installed or signed in yet, **never** ask them to run a terminal command or create an SSH/API key manually!
   - Explain what needs installing for the chosen host and ask before installing it or opening sign-in.
   - When they say yes, call `liftoff_prepare_computer` with `action: "install_and_sign_in"` and `target: "<cloud>"` (or `liftoff prepare <cloud> --install --login`), which installs the official helper automatically and pops open their web browser to click **Allow** (or opens the exact token page and saves their pasted token privately via `action: "save_token"`).
4. **Check the source and hosting cost**
   - Use `liftoff preview <recipe-id> --sample` for examples and `liftoff preview` for the saved source. Explain what the keyword check saw. Local snapshots need manual updates and stay on this computer.
   - Run `liftoff deploy -c <cloud> --dry-run` with the requested options. Explain the hosting estimate, potential usage charges and separate model costs. Obtain approval before provisioning and use `--allow-paid` only for explicitly approved costs. Honor strict-free requests.
   - Connect subscription sign-in (`npx --yes @tntgrowth/liftoff connect-subscription --cli <claude|codex|gemini>`, which works natively across macOS, Linux, and Windows without manual `.sh` commands), run `liftoff security-audit`, trigger their first cloud run, and **ALWAYS display the formatted `handoff.formattedCard` and `handoff.copyPasteAgentPrompt` verbatim in a fenced code block** (especially in Codex Desktop App and Claude Code Desktop App) so the user has their exact VM name, project ID & project number, zone, OS user (`agent`), Secret Manager identifier, installed CLI binaries, and ready-to-paste prompt for other repos or GitHub Actions!
