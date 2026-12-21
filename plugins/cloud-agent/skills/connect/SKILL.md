---
name: connect
description: >-
  Add zero-code connectors (Slack, ClickUp, HubSpot, Linear, GitHub, BigQuery, Snowflake,
  Databricks, ClickHouse, dbt, PostHog, Synter, Postgres/MySQL), outbound alerts, or hosted
  Claude Artifacts (.html / .jsx / .tsx) with Connector Guard safety checks.
---

# Zero-Code Connectors, Warehouses & Hosted Artifacts (`/connect`)

Connect external sources, MCP tools, outbound digests, or custom `.html`/`.jsx`/`.tsx` Artifacts without writing glue code:

1. **Share Existing Local Claude / Codex / Gemini MCPs (`sync-local`):**
   - `npx --yes @tntgrowth/liftoff@latest connect sync-local` (copies local MCP servers into `agent/workspace/.mcp.json` while scrubbing hardcoded secrets into `${ENV_VAR}` references).
2. **Inbound Data Sources & Cloud Warehouses (`agent/connectors.json`):**
   - **Analytics & Warehouses (Read-Only + Scan Caps):** `bigquery` (`maximumBytesBilled` guardrail), `snowflake`, `databricks`, `clickhouse`, `dbt`, `posthog`, `sql-postgres`, `sql-mysql`, `sql-sqlite`.
   - **Paid Media & GTM:** `synter` (43+ ad platforms via Synter MCP), `clay` (signed webhook), `hubspot`, `stripe`.
   - **Team & Engineering:** `slack`, `clickup`, `linear`, `jira`, `github`, `gmail`, `outlook`, `zendesk`, `servicenow`, `inbound-webhook`, `http-json`.
   - Example: `npx --yes @tntgrowth/liftoff@latest connect bigquery --project "<gcp-project>" --max-bytes 1073741824`
3. **Outbound Digests (`agent/connectors.json`):**
   - `slack-digest`, `teams-digest`, or `webhook` (or keep silent in shadow mode with `--no-alerts`).
4. **Host or Replicate an Artifact (`agent/artifact/`):**
   - `npx --yes @tntgrowth/liftoff@latest import-artifact "<file-or-url>"` hosts `.html` or `.jsx`/`.tsx` desks behind Google Sign-In on `/team` with zero 300 KB size cap.
5. **Store Credentials Safely & Run Connector Guard:**
   - Save tokens strictly into LiftOff's encrypted vault (never plaintext `.env`):
     ```bash
     read -r -s -p "Paste token: " VAL && echo "" && printf '%s' "$VAL" | npx --yes @tntgrowth/liftoff@latest vault set <ENV_NAME> --sync && unset VAL
     ```
   - Verify read-only SQL & blast-radius rules via `npx --yes @tntgrowth/liftoff@latest guard check`.
