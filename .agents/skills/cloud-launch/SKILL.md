---
name: cloud-launch
description: >-
  Friendly plain-English wizard to migrate a working local Claude or Codex agent
  (or build a new one from a description) and deploy it autonomously to the cloud
  with zero GitHub account required. Activate whenever the user asks to set up,
  migrate, onboard, or launch their agent in the cloud.
---

# Cloud Agent Launch Skill (Codex / Antigravity / Claude)

Follow the conversational, zero-GitHub onboarding procedure in `plugins/cloud-agent/skills/launch/SKILL.md` (or `./SKILL.md` when installed globally) and `ONBOARDING.md`:

1. If not already inside an agent project directory, scaffold a standalone project locally using the bundled offline `scaffold.sh` script (`~/CloudAgents/<slug>`) — **never require GitHub or `gh` CLI!**
2. Run `npm run --silent agent:cloud -- preflight` to inspect subscriptions (`claude` / `codex`) and Google Cloud projects.
3. Ask **one plain-English question at a time**: what the agent should do (or folder/Claude Artifact to import), schedule (*"Weekdays at 8:30am Eastern"*), and **proactively recommend** whether to run headless + Slack-only (`UI_ENABLED="false"`, great for simple alerts/digests) vs. turning on the Shared Team Web App (`UI_ENABLED="true"`, great for multiplayer triage desks, client trackers, and shared Artifacts).
4. Save `agent.config.env`, verify locally (`npm run agent:run -- --dry-run`), deploy directly from their computer via `./deploy/provision-gcp.sh`, connect subscription auth via `./deploy/connect-subscription.sh`, run `npm run agent:cloud -- run-now`, and share their live dashboard URL!
