# Workspace Agent Instructions (Codex / General Agents)

This directory (`agent/workspace/`) is the home for **workspace / tool-using agents** when running in `AGENT_MODE=workspace` or `AGENT_MODE=hybrid` with OpenAI Codex (`codex exec -C agent/workspace`) or other CLI agents.

## Migrating Your Local Agent Here
If you already have a working local Codex or CLI agent on your computer:
1. Copy your `AGENTS.md`, `.agents/skills/`, MCP configurations, and domain scripts into `agent/workspace/`.
2. Reference external API credentials via environment variables (populated in RAM from Secret Manager during cloud runs) rather than committing tokens.
3. Keep `AGENT_SANDBOX=read-only` unless your agent must write files inside `agent/workspace/`.

## Default Starter Task
Read the operational context passed on stdin and return a crisp Markdown executive summary of active risks, immediate actions, and system health.
