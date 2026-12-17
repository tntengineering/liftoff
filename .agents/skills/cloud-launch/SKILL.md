---
name: cloud-launch
description: >-
  Friendly plain-English wizard to migrate a working local Claude or Codex agent
  (or build a new one from a description) and deploy it autonomously to the cloud.
  Activate whenever the user asks to set up, migrate, onboard, or launch their agent in the cloud.
---

# Cloud Agent Launch Skill (Codex / Antigravity / Claude)

Follow the conversational, non-technical onboarding procedure in `plugins/cloud-agent/skills/launch/SKILL.md` and `ONBOARDING.md`:

1. Run `npm run agent:cloud -- preflight` first so you already know what subscriptions (`claude` / `codex`), GitHub login, and Google Cloud projects exist on this computer.
2. Ask **one plain-English question at a time** (no jargon, no raw cron/`OnCalendar` syntax):
   - Existing folder to import (`npm run agent:import -- "<path>"`) vs. plain-English description of what to check/do?
   - Plain-English schedule (e.g., *"Weekdays at 8:30am Eastern"*, *"Every hour"*) + whether they want the private Google Sign-In web dashboard + teammate emails?
3. Save configuration, run a local verification pass (`npm run agent:run -- --dry-run`), commit/push, run `./deploy/provision-gcp.sh` (which auto-sets GitHub Actions variables via `gh`), guide `./deploy/connect-subscription.sh`, run `npm run agent:cloud -- run-now`, and present their live dashboard URL!
