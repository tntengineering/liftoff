# Workspace Agent Instructions (Google Gemini CLI)

This directory (`agent/workspace/`) is the home for **workspace / tool-using agents** when running in `AGENT_MODE=workspace` or `AGENT_MODE=hybrid` with Google Gemini CLI (`gemini`).

## Migrating Your Local Gemini Agent Here
If you already have a working local Gemini CLI project on your computer:
1. Copy your `GEMINI.md`, `.gemini/` skills/settings, MCP configurations, and helper scripts into `agent/workspace/`.
2. Keep secrets out of files—reference environment variables materialized in RAM from Secret Manager during cloud runs.
3. Keep `AGENT_SANDBOX=read-only` unless your agent intentionally edits workspace files.

## Default Starter Task
Read the operational context passed on stdin and return a crisp Markdown executive summary of active risks, immediate actions, and system health.
