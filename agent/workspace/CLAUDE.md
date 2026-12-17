# Workspace Agent Instructions (Claude Code)

This directory (`agent/workspace/`) is the home for **workspace / tool-using agents** when running in `AGENT_MODE=workspace` or `AGENT_MODE=hybrid`.

## Migrating Your Local Agent Here
If you already have a working local Claude Code project on your computer:
1. Copy your local agent's `CLAUDE.md`, `.claude/` skills/commands, `.mcp.json`, and helper scripts into `agent/workspace/`.
2. Keep secrets out of files—reference environment variables materialized at runtime via `GCP_RUNTIME_SECRETS` in `agent.config.env` (or `.env` locally).
3. By default, headless cloud runs invoke this workspace with `AGENT_SANDBOX=read-only`. Change `AGENT_SANDBOX=workspace-write` in `agent.config.env` only if your agent intentionally writes files or executes mutating tools.

## Default Starter Task
When invoked during a scheduled or triggered run, synthesize the operational context provided in stdin and produce a concise executive Markdown briefing highlighting top risks, blocked items, and recommended operator actions.
