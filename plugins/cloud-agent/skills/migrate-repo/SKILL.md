---
name: migrate-repo
description: >-
  Migrate an existing GitHub repository or laptop script (Python, Node, Go, Rust, or AI CLI
  workflow) into an unattended LiftOff cloud agent with plain-code data pulls, silent shadow
  runs, side-by-side baseline comparisons, multi-seat usage failover, encrypted vault secrets,
  owner watchdog alerts, and a hosted team desk.
---

# Migrate an Existing Repo or Laptop Agent to the Cloud (`/migrate-repo`)

Guide the user one plain-English question at a time to move an existing repository or laptop-bound workflow into LiftOff without rewriting their core domain scripts.

## Step-by-Step Procedure

1. **Scaffold Safely & Import Code (Never Copy `.env` Files):**
   - Scaffold a clean LiftOff project at `~/CloudAgents/<slug>`:
     ```bash
     npx --yes @tntgrowth/liftoff@latest bootstrap "<Agent Name>" --dir ~/CloudAgents/<slug>
     ```
   - Clone or import their repo into `agent/workspace/` using `npx --yes @tntgrowth/liftoff@latest import "<source-folder>"` (automatically skips `.env`, `.pem`, and raw credential files).
   - Set `LIFTOFF_RUNNER_EXEC` in `agent.config.env` if their repo already has a primary runner entrypoint (for example `python3 engine/run.py`).

2. **Keep Data Collection in Plain Code (Subscription AI Only Scores & Writes):**
   - Audit their workflow so deterministic data pulls (Slack, ClickUp, Fathom REST API, Google Sheets, BigQuery, Snowflake, Postgres, ClickHouse, HubSpot) run as plain Python/Node/SQL scripts or `agent/connectors.json` presets rather than burning interactive AI subagent tokens.
   - Ensure metered API keys (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`) stay stripped (`ALLOW_API_KEY_BILLING=false`) so the subscription CLI only executes scoring and synthesis.

3. **Silent Shadow Mode + Side-by-Side Baseline Comparison:**
   - Start with `--no-alerts` and staged `/actions` (`AGENT_SANDBOX="read-only"` unless workspace output files are needed) so zero messages post to live team channels during validation.
   - Help wire a side-by-side diff script or `npx --yes @tntgrowth/liftoff@latest eval` golden cases comparing cloud judgments against the previous owner's baseline run, citing exact evidence IDs whenever a client or item is scored differently.

4. **Multi-Seat Usage Failover, Encrypted Vault & Owner Watchdog:**
   - Migrate secrets out of laptop `.env` files into LiftOff's zero-`.env` vault (`npx --yes @tntgrowth/liftoff@latest vault set <KEY> --sync`).
   - Configure a multi-seat bounce-back chain (`npx --yes @tntgrowth/liftoff@latest accounts chain "claude:seat1,claude:seat2" --policy automatic`) so mid-run subscription caps resume automatically.
   - Enable owner-only `liftoff watchdog` alerts and `liftoff telemetry` so missed schedules, `HOLD` gates, token volume, and 1-tap `/reauth` links are visible without spamming team Slack.

5. **Deploy Schedule, Host Desk UI & Prepare Ownership Cutover:**
   - Set the exact schedule (for example `"Tue and Thu at 12:15 AM ET"`):
     ```bash
     npx --yes @tntgrowth/liftoff@latest deploy -c <gcp|aws|cloudflare|ssh|docker> --tools python,github,database,devtools --no-alerts --connect-subscription
     ```
   - Host any generated `.html` or `.jsx`/`.tsx` desk report in `agent/artifact/` behind Google Sign-In (`npx --yes @tntgrowth/liftoff@latest cloud share <reviewer-email>`) with zero 300 KB Artifact cap, and output the 3-step cutover checklist for flipping live once reviewers sign off.
