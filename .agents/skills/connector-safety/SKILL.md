---
name: connector-safety
description: >-
  Universal Connector & Database Safety Firewall (`liftoff db-guard` / `liftoff guard`).
  Activate whenever connecting SQL databases (PostgreSQL, MySQL, Snowflake, BigQuery,
  ClickHouse, SQLite), CRMs (HubSpot, Salesforce), Paid Media APIs (Google Ads, Meta Ads,
  Synter), Billing APIs (Stripe), or third-party MCP servers to prevent SQL injection,
  destructive deletes, bulk record wipes, runaway ad-spend spikes, and superuser credentials.
---

# Universal Connector & Database Safety Firewall (`connector-safety`)

Use this skill whenever setting up, auditing, or troubleshooting database connections, SaaS API keys, OAuth scopes, or third-party `.mcp.json` servers so LiftOff never executes destructive deletes, SQL injection, runaway ad-spend mutations, or full-table production locks.

## Golden Safety Rules (Run Quietly for the User)

1. **Provision Read-Only Database Roles First (Never Use `postgres`, `root`, or `admin`):**
   - Before saving `POSTGRES_READONLY_URL`, `MYSQL_READONLY_URL`, `SNOWFLAKE_ACCESS_TOKEN`, or `CLICKHOUSE_PASSWORD`, generate least-privilege `liftoff_reader` SQL statements:
     ```bash
     node ./bin/liftoff.mjs db-guard sql-role --engine <postgres|mysql|snowflake|bigquery|clickhouse|sqlite> --database <db_name>
     ```
   - Generated roles enforce `NOSUPERUSER`, `default_transaction_read_only = on`, `statement_timeout = '10s'`, `lock_timeout = '2s'`, and `GRANT SELECT` only, making `DELETE`, `DROP`, `TRUNCATE`, or `ALTER` impossible at the database engine level.

2. **Enforce Least-Privilege SaaS & Billing Credentials:**
   - **Stripe:** Never store `sk_live_*` full-access secret keys. Guide the user to create a Restricted Key (`rk_live_*`) with Read-only permissions.
   - **Synter / Paid Media:** Prefer `--read-only` on MCP servers (`liftoff connect synter`), or keep `maxBudgetDeltaPct` (default `20%`) and `maxDailySpendUsd` (default `$1,000/day`) active in `agent/connector-policy.json` so budget changes stage in `/actions` for human Reply-to-Approve.
   - **Zero `.env` Files:** Store all database URLs and API tokens in the OS Keychain + AES-256-GCM vault (`liftoff vault set <KEY> --sync`), never in plaintext `.env` files.

3. **Wrap Third-Party `stdio` MCP Servers Behind the Host Firewall:**
   - Third-party `.mcp.json` servers (`hubspot`, `github`, `notion`, `linear`, `stripe`, `synter`) often expose `delete_*`, `drop_*`, `refund_*`, or bulk-update tools on the same token used for reads.
   - Run:
     ```bash
     node ./bin/liftoff.mjs db-guard wrap-mcp
     ```
   - This wraps every workspace `stdio` server behind `liftoff db-guard mcp-stdio`, which intercepts JSON-RPC `tools/call` on the host:
     - Read tools (`get_*`, `list_*`, `search_*`, `query_*`) pass through.
     - Mutating tools (`create_*`, `update_*`, `pause_*`, budget shifts) stage into SQLite `/actions` with a deterministic `Idempotency-Key` for human Reply-to-Approve.
     - Destructive tools (`delete_*`, `drop_*`, `purge_*`, `refund_*`, `cancel_subscription`, HTTP `DELETE`, GraphQL destructive mutations, and bulk arrays exceeding `maxBulkItems`) are blocked before reaching the upstream server.

4. **Verify Query Plans & Audit Before Going Live:**
   - Check SQL poll queries for missing indexes or full-table scans before scheduling:
     ```bash
     node ./bin/liftoff.mjs db-guard explain --engine <postgres|mysql|sqlite> --query "SELECT ..." --url <conn-or-path>
     ```
   - Run the full connector and database safety audit (add `--live` to verify live PostgreSQL role privileges):
     ```bash
     node ./bin/liftoff.mjs db-guard check
     ```
   - Or call the `liftoff_db_guard` MCP tool (`action: "check" | "sql_role" | "inspect_call" | "wrap_mcp" | "explain" | "policy" | "reset_breaker"`).
