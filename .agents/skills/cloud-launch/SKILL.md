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
3. Ask **one plain-English question at a time** (folder to import vs. plain-English goal, schedule like *"Weekdays at 8:30am Eastern"*, and whether they want the private Google Sign-In web dashboard).
4. Save `agent.config.env`, verify locally (`npm run agent:run -- --dry-run`), deploy directly from their computer via `./deploy/provision-gcp.sh`, connect subscription auth via `./deploy/connect-subscription.sh`, run `npm run agent:cloud -- run-now`, and share their live dashboard URL!
