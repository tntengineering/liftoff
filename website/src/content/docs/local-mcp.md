---
title: Local AI MCP bridge
description: Query your cloud agent's persistent SQLite database and configure agents directly from Claude Desktop, Claude Code, Codex, and Gemini CLI.
---

<div class="liftoff-themed-diagram">
  <img class="diagram-light" src="/liftoff/assets/shared-brain-banner.svg" alt="LiftOff local AI SQLite MCP bridge" width="1200" height="320" />
  <img class="diagram-dark" src="/liftoff/assets/shared-brain-banner-dark.svg" alt="LiftOff local AI SQLite MCP bridge" width="1200" height="320" />
</div>

Without LiftOff, asking your local AI *"What is urgent today?"* forces it to re-poll Slack, Jira, HubSpot, and GitHub from scratch, burning context window tokens and missing items teammates already resolved.

LiftOff includes a zero-dependency stdio MCP server (`src/mcp/server.ts`) wired automatically into **Claude Desktop**, **Claude Code**, **OpenAI Codex**, and **Gemini CLI** during `liftoff bootstrap` or `liftoff install-mcp`.

## Built-in MCP tools (`16` tools)

| MCP tool | Purpose |
|---|---|
| `liftoff_list_agents` | Lists all configured local and cloud agents with schedule and status. |
| `liftoff_get_briefing` | Syncs the latest cloud `agent.db` + teammate overrides and returns urgent, blocked, and completed items. |
| `liftoff_query_items` | Filters evaluated items by `priority`, `action_only`, `owner`, `source`, or search query. |
| `liftoff_sql_query` | Executes validated read-only `SELECT` / `WITH` SQL queries across full historical runs, items, annotations, and memory in `agent.db`. |
| `liftoff_save_update` | Writes `@owner` claims, priority overrides, or resolution notes back to the shared cloud workspace. |
| `liftoff_trigger_run` | Queues an immediate run on the cloud runner. |
| `liftoff_configure_agent` | Updates schedule, engine, execution mode, UI toggle, admin emails, and `RUBRIC.md` (1:1 parity with `/setup`). |
| `liftoff_manage_accounts` | Configures 2 to 4+ account bounce-back chains, sets `automatic` vs. `pause` quota policy, and switches/resumes checkpoints. |
| `liftoff_import_folder` | Safely imports an existing local agent folder (skipping `.env` and private keys). |
| `liftoff_replicate_artifact` | Replicates an HTML or React Artifact URL (or source snippet) into `agent/artifact/` and synthesizes `RUBRIC.md`. |
| `liftoff_deploy_cloud` | Runs `liftoff deploy -c <cloud>` with the `$0.00/mo` Free-Tier Billing Failsafe and optional Ollama VM auto-install. |
| `liftoff_security_audit` | Runs the 12-point runtime security, SSRF firewall, secret hygiene, and SHA-256 audit-chain verification check. |
| `liftoff_prepare_computer` | Checks AI logins and cloud helpers, installs missing CLIs automatically, and launches browser sign-in. |
| `liftoff_starter_recipes` | Lists/applies ready-made Starter Recipes and renders a 100% read-only Practice Preview Card. |
| `liftoff_handle_reply` | Processes two-way plain-English replies (`Approve`, `Assign <id> to @owner`, `Learn: <rule>`). |
| `liftoff_oauth_connect` | Connects Slack, Teams, Gmail, Outlook, HubSpot, Linear, or GitHub via Browser OAuth first (`save_token_fallback` for devs). |

## Manual registration

`liftoff bootstrap` wires these configs automatically. To register manually:

```bash
liftoff install-mcp
```
