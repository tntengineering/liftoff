---
name: launch
description: >-
  Guided plain-English wizard to create a new 24/7 cloud agent, provision a standalone AI VM,
  or review hosting options for Claude, OpenAI Codex, Gemini or an open-weight model.
---

# Zero-GitHub, Plain-English Cloud Agent Launch Wizard (`/launch`)

Guide a non-technical or technical user one plain-English question at a time to get their agent running autonomously in the cloud without requiring manual cloud console setup or `.env` files.

## Golden Rules
1. Explain that a hosted agent can run while the laptop sleeps. Offer a local preview first. Hosting and model plans may both cost money.
2. **One question per message:** Skip anything the user already specified in their prompt!
3. **Prefer Unified CLI & MCP Helpers:** Use `liftoff_guided_setup`, `liftoff_prepare_computer`, and `npx --yes @tntgrowth/liftoff@latest deploy` instead of asking the user to run shell scripts manually.

## Step-by-Step Procedure

1. **Bootstrap & Preflight:**
   - If the current directory is not already a LiftOff agent project, scaffold a clean workspace in `~/CloudAgents/<slug>`:
     ```bash
     npx --yes @tntgrowth/liftoff@latest bootstrap "<Agent Name>" --dir ~/CloudAgents/<slug>
     ```
   - Run `npx --yes @tntgrowth/liftoff@latest preflight --json` quietly to see which AI subscriptions (`claude`, `codex`, `gemini`, `ollama`) and cloud CLIs are already signed in.

2. **Configure Harness, Sources, Schedule & Alerts:**
   - Support **any combination** requested by the user:
     - **Standalone Always-On VM (e.g., PR Reviewer or Open-Weight Brain):** `--always-on --no-sources --no-alerts --tools github,devtools` (or `--model glm4:9b` / `qwen2.5-coder:14b`).
     - **Scheduled Ops / Growth Desk:** Parse plain-English schedules including multi-day timezones like `"Tue and Thu at 12:15 AM ET"` or `"Weekdays at 8:00 AM PT"`.
     - **Data Sources & Guardrails:** Connect Slack, ClickUp, HubSpot, Linear, GitHub, BigQuery (`maximumBytesBilled`), Snowflake, Databricks, ClickHouse, dbt, PostHog, Synter, or Postgres/MySQL (`liftoff guard check`), and store keys strictly via `liftoff vault set <KEY> --sync` (never plaintext `.env`).

3. **Preview the source and hosting plan**
   - Try `liftoff preview <recipe-id> --sample` for an example. Use `liftoff preview` to check a configured source and explain whether it returned real records. Local spreadsheet snapshots stay on the computer.
   - Start with `liftoff deploy -c <cloud> --dry-run` with the requested options. Explain the estimate, possible additional charges and any blocked configuration. Only provision after approval. Add `--allow-paid` only with explicit approval of that cost. Honor strict-free requests.
     ```bash
     npx --yes @tntgrowth/liftoff@latest deploy -c <cloud> [--project <gcp-id>] [--harness <cli>] [--tools github,devtools,python,database] [--always-on] [--no-sources] [--no-alerts] [--strict-free] [--connect-subscription]
     ```

4. **Wire Local MCP & Output Full Handoff Card:**
   - Run `npx --yes @tntgrowth/liftoff@latest install-mcp` so local Claude, Codex, and Gemini sessions can query the SQLite brain directly.
   - Always print the full **VM Handoff Summary Card + Copy-Paste Prompt** (`npx --yes @tntgrowth/liftoff@latest handoff --save`) in a fenced code block alongside the live dashboard URL (if `UI_ENABLED=true`).
