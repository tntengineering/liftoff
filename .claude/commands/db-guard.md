---
description: Audit SQL, SaaS, Ads, Billing & MCP connectors, generate read-only DB roles, and wrap stdio MCP servers behind LiftOff's destructive/spend firewall
---

Run LiftOff's Universal Connector & Database Safety Firewall (`liftoff db-guard`) for the user and summarize findings in plain English:

1. Run `node ./bin/liftoff.mjs db-guard check` (or call `liftoff_db_guard` with `action: "check"`).
2. If any database connector uses a root/superuser account (`postgres`, `root`, `admin`), generate a read-only `liftoff_reader` role with `node ./bin/liftoff.mjs db-guard sql-role --engine <postgres|mysql|snowflake|bigquery|clickhouse>`.
3. If any third-party `stdio` MCP server in `agent/workspace/.mcp.json` is unwrapped, offer to wrap it with `node ./bin/liftoff.mjs db-guard wrap-mcp` so destructive calls (`delete_*`, `drop_*`, `refund_*`, HTTP `DELETE`) are blocked and writes stage in `/actions` with `Idempotency-Key` replay protection.
