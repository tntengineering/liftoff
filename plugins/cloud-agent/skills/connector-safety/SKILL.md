---
name: connector-safety
description: >-
  Universal Connector & Database Safety Firewall (`liftoff db-guard` / `liftoff guard`).
  Audits SQL, CRM, Ads/Synter, Stripe, and `.mcp.json` credentials, generates read-only
  `liftoff_reader` roles, checks `EXPLAIN` query plans, and wraps `stdio` MCP servers so
  destructive calls and unapproved spend spikes are blocked at the host boundary.
---

# Universal Connector & Database Safety Firewall (`/db-guard`)

Protect every external database, SaaS API, paid-media account, and MCP server connected to LiftOff:

1. **Audit all configured connectors, DB URLs, Stripe keys, `.mcp.json` servers, and circuit breakers:**
   ```bash
   node ./bin/liftoff.mjs db-guard check
   ```
2. **Generate least-privilege read-only SQL role DDL (`postgres`, `mysql`, `snowflake`, `bigquery`, `clickhouse`, `sqlite`):**
   ```bash
   node ./bin/liftoff.mjs db-guard sql-role --engine postgres --database app_production
   ```
3. **Wrap third-party `.mcp.json` stdio servers behind LiftOff's JSON-RPC tool-call firewall:**
   ```bash
   node ./bin/liftoff.mjs db-guard wrap-mcp
   ```
4. **Verify SQL query plans (`EXPLAIN`) for full-table scans before scheduling:**
   ```bash
   node ./bin/liftoff.mjs db-guard explain --engine sqlite --query "SELECT id FROM items LIMIT 10" --url .agent-data/agent.db
   ```
5. **Preflight a candidate tool call or tune blast-radius thresholds (`maxBulkItems`, `maxBudgetDeltaPct`, `maxDailySpendUsd`):**
   ```bash
   node ./bin/liftoff.mjs db-guard inspect-call --connector hubspot --tool delete_contact
   node ./bin/liftoff.mjs db-guard policy --max-bulk 10 --max-budget-delta 20 --max-daily-spend 1000
   ```
