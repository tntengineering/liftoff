---
name: guardrails
description: >-
  Enroll non-technical Claude Code and OpenAI Codex teammates into Managed Team Guardrails
  (`liftoff guard enroll --role marketer|analyst|operator|builder`), enforcing real-time
  PreToolUse blast-radius checks, isolated draft worktrees, automatic session-end deliverable
  snapshots, and `/agents` org seat visibility.
---

# Managed Team Guardrails for Claude Code & Codex (`/guardrails`)

Protect non-technical teammates (marketers, GMs, analysts, operators) running Claude Code or OpenAI Codex locally or in the cloud without slowing down work:

1. **Enroll a Workspace or Laptop Under a Role Profile:**
   ```bash
   npx --yes @tntgrowth/liftoff@latest guard enroll --role marketer --user "cate@company.com"
   ```
   - **Roles:** `marketer` (strictest: isolated sandbox worktree, blocks `rm -rf`/`DROP`/`.env` reads, stages all ad/CRM writes >15% delta in `/actions`), `analyst`, `operator`, or `builder`.
   - Pass `--global` to enforce across every folder on an employee's laptop (`~/.liftoff/org-policy.json`).

2. **How Real-Time `PreToolUse` & `Stop` Hooks Protect the Team Automatically:**
   - **`PreToolUse` Hook:** Intercepts destructive shell commands (`rm -rf`, `git push --force`, `curl | sh`), blocks reading `.env` or SSH/cloud keys, prevents tampering with `org-policy.json` or `.claude/settings.local.json`, and routes mutating HubSpot/Stripe/Google Ads/Synter MCP calls into `/actions` for a manager's 1-reply approval.
   - **`Stop` Hook (Protected Auto-Save):** Never pushes to `main`. Automatically scans deliverables for leaked secrets, saves a SHA-256 verified snapshot in `.agent-data/protected-saves/<session-id>/` on an isolated `liftoff/draft/<user>-<date>` branch, and logs the deliverable so work never disappears on a laptop.

3. **Inspect the Org Seat & Activity Ledger:**
   ```bash
   npx --yes @tntgrowth/liftoff@latest guard ledger
   ```
   Or open the **Agents & Cost (`/agents`)** tab in the web dashboard to review enrolled seats, blocked risky calls, staged approvals, and saved deliverables.
