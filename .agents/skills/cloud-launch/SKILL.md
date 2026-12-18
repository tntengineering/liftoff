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
4. Save `agent.config.env`, verify locally (`npm run agent:run -- --dry-run`), and deploy to the user's chosen cloud via `liftoff deploy -c <gcp|cloudflare|aws|azure|digitalocean|linode|fly|hetzner|ssh|docker>` (or the `liftoff_deploy_cloud` MCP tool):
   - Always start on `$0.00/mo` free infrastructure (`gcp` `e2-micro` in `us-east1`, `cloudflare` R2 + Access, `azure` `Standard_B1s`, `aws` `micro_3_0`, or `docker`) unless the user picks a paid host or an oversized open-weight model.
   - If the user wants an open-weight model installed directly on the VM, pass `--model <qwen3:0.6b|gemma3:4b|qwen3:8b>` (`liftoff deploy -c gcp --model qwen3:0.6b` stays `$0.00/mo` on free `e2-micro`; larger models trigger the Billing Failsafe so you can quote the exact `+$X.XX/mo` difference and ask before passing `--allow-paid`).
   - Connect subscription auth via `./deploy/connect-subscription.sh` (when using Claude/Codex/Gemini), run `liftoff security-audit` to confirm secret isolation, trigger `npm run agent:cloud -- run-now`, and share their live dashboard URL!
