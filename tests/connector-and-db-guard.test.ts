import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { decideAndExecuteStagedAction } from "../src/agent/action-queue.ts";
import {
  assertReadOnlySqlQuery,
  buildSafeMysqlCliInvocation,
  buildSafePostgresCliInvocation,
  substituteSafeSqlCursor,
} from "../src/agent/connectors.ts";
import { loadConfig } from "../src/config.ts";
import { executeLiftoffMcpTool, LIFTOFF_MCP_TOOLS } from "../src/mcp/server.ts";
import {
  auditConnectorAndDbSafety,
  explainReadOnlySqlSafety,
  generateReadOnlyDatabaseRoleSql,
  getConnectorBreakerState,
  inspectConnectorToolCall,
  recordConnectorFailure,
  recordConnectorSuccess,
  resetConnectorBreaker,
  saveConnectorGuardPolicy,
  wrapWorkspaceStdioMcpServers,
} from "../src/security/connector-guard.ts";
import { AgentDatabase } from "../src/storage/db.ts";
import { createStorageAdapter } from "../src/storage/index.ts";

describe("Universal Connector & Database Safety Firewall (liftoff db-guard)", () => {
  it("blocks second-order {{cursor}} SQL injection while permitting ISO timestamps and safe scalar cursors", () => {
    for (const maliciousCursor of [
      "0 OR id IS NOT NULL",
      "1 UNION ALL SELECT password FROM users",
      "2026-01-01' OR '1'='1",
      "OR",
      "SELECT",
      "1; DROP TABLE deals",
    ]) {
      assert.throws(
        () =>
          substituteSafeSqlCursor(
            "SELECT id, updated_at FROM events WHERE id > {{cursor}} LIMIT 20",
            maliciousCursor,
          ),
        /Unsafe SQL cursor watermark rejected/,
      );
    }

    const numericRes = substituteSafeSqlCursor(
      "SELECT id FROM events WHERE id > {{cursor}} LIMIT 20",
      "1042",
    );
    assert.equal(numericRes.renderedQuery, "SELECT id FROM events WHERE id > 1042 LIMIT 20");

    const autoQuotedIso = substituteSafeSqlCursor(
      "SELECT id FROM events WHERE updated_at > {{cursor}} LIMIT 20",
      "2026-12-20T14:30:00Z",
    );
    assert.equal(
      autoQuotedIso.renderedQuery,
      "SELECT id FROM events WHERE updated_at > '2026-12-20T14:30:00Z' LIMIT 20",
    );

    const alreadyQuotedSpaceIso = substituteSafeSqlCursor(
      "SELECT id FROM events WHERE updated_at > '{{cursor}}' LIMIT 20",
      "2026-12-20 14:30:00",
    );
    assert.equal(
      alreadyQuotedSpaceIso.renderedQuery,
      "SELECT id FROM events WHERE updated_at > '2026-12-20 14:30:00' LIMIT 20",
    );
  });

  it("blocks row-locking clauses and sleep/DoS functions in assertReadOnlySqlQuery", () => {
    for (const unsafeSql of [
      "SELECT id, email FROM customers WHERE id = 1 FOR UPDATE",
      "SELECT id FROM orders FOR SHARE",
      "SELECT id FROM orders LOCK IN SHARE MODE",
      "SELECT pg_sleep(30)",
      "SELECT SLEEP(10)",
      "SELECT BENCHMARK(1000000, MD5('probe'))",
      "SELECT pg_terminate_backend(42)",
    ]) {
      assert.throws(() => assertReadOnlySqlQuery(unsafeSql), /read-only SQL guard/);
    }

    const clean = assertReadOnlySqlQuery(
      "SELECT id, status, updated_at FROM orders WHERE status = 'open' ORDER BY updated_at DESC LIMIT 25;",
    );
    assert.ok(clean.startsWith("SELECT id, status"));
  });

  it("isolates Postgres and MySQL passwords out of process argv and sets server-side timeouts", () => {
    const pg = buildSafePostgresCliInvocation(
      "postgresql://liftoff_reader:s3cr3tPass!@db.internal.example:5432/analytics?sslmode=require",
      ["-c", "SELECT 1"],
      9_000,
    );
    assert.equal(pg.env.PGPASSWORD, "s3cr3tPass!");
    assert.equal(pg.env.PGUSER, "liftoff_reader");
    assert.equal(pg.env.PGHOST, "db.internal.example");
    assert.equal(pg.env.PGSSLMODE, "require");
    assert.match(String(pg.env.PGOPTIONS), /default_transaction_read_only=on/);
    assert.match(String(pg.env.PGOPTIONS), /statement_timeout=9000/);
    assert.match(String(pg.env.PGOPTIONS), /lock_timeout=2000/);
    for (const arg of pg.args) {
      assert.ok(!arg.includes("s3cr3tPass!"), `Password leaked into psql argv: ${arg}`);
    }

    const my = buildSafeMysqlCliInvocation(
      "mysql://liftoff_reader:myS3cret99@mysql.internal.example:3306/crm",
      "SELECT id FROM leads LIMIT 5",
      8_000,
    );
    assert.equal(my.env.MYSQL_PWD, "myS3cret99");
    for (const arg of my.args) {
      assert.ok(!arg.includes("myS3cret99"), `Password leaked into mysql argv: ${arg}`);
    }
    assert.ok(my.args.some((a) => a.includes("SET SESSION transaction_read_only = 1")));
    assert.ok(my.args.some((a) => a.includes("SET SESSION max_execution_time = 8000")));
  });

  it("classifies read, mutating, spend-spike, bulk, and destructive tool calls across SQL, SaaS, GraphQL, and Ads", () => {
    const readCall = inspectConnectorToolCall({
      connectorId: "hubspot",
      toolName: "get_deal",
      args: { dealId: "deal-101" },
    });
    assert.equal(readCall.decision, "allow_read");
    assert.match(readCall.idempotencyKey, /^liftoff-idem-[a-f0-9]{32}$/);

    const destructiveTool = inspectConnectorToolCall({
      connectorId: "hubspot",
      toolName: "delete_contact",
      args: { contactId: "c-99" },
    });
    assert.equal(destructiveTool.decision, "block_destructive");
    assert.equal(destructiveTool.riskCategory, "destructive_tool");

    const httpDelete = inspectConnectorToolCall({
      connectorId: "rest-crm",
      toolName: "request",
      args: { method: "DELETE", path: "/v1/customers/42" },
    });
    assert.equal(httpDelete.decision, "block_destructive");

    const gqlDelete = inspectConnectorToolCall({
      connectorId: "linear",
      toolName: "graphql_request",
      args: { query: 'mutation { deleteIssue(id: "ISS-9") { success } }' },
    });
    assert.equal(gqlDelete.decision, "block_destructive");
    assert.equal(gqlDelete.riskCategory, "destructive_sql_or_graphql");

    const badSqlTool = inspectConnectorToolCall({
      connectorId: "postgres-mcp",
      toolName: "query",
      args: { sql: "DROP TABLE production_users" },
    });
    assert.equal(badSqlTool.decision, "block_destructive");

    const bulkBlast = inspectConnectorToolCall({
      connectorId: "hubspot",
      toolName: "update_contacts",
      args: {
        contact_ids: Array.from({ length: 15 }, (_, i) => `c-${i}`),
      },
    });
    assert.equal(bulkBlast.decision, "block_destructive");
    assert.equal(bulkBlast.riskCategory, "bulk_blast_radius");

    const spendSpike = inspectConnectorToolCall({
      connectorId: "synter",
      toolName: "adjust_campaign_budget",
      args: { campaign_id: "cmp-1", previous_budget: 200, daily_budget: 450 },
    });
    assert.equal(spendSpike.decision, "stage_for_approval");
    assert.equal(spendSpike.riskCategory, "spend_delta_guard");

    const normalWrite = inspectConnectorToolCall({
      connectorId: "slack",
      toolName: "post_message",
      args: { channel: "C123", text: "Daily ROAS summary" },
    });
    assert.equal(normalWrite.decision, "stage_for_approval");
    assert.equal(normalWrite.riskCategory, "mutating_write");
  });

  it("audits superuser DB roles, Stripe sk_live_* keys, and unwrapped stdio MCPs, then passes after remediation", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-db-guard-audit-"));
    try {
      fs.mkdirSync(path.join(tmpDir, "agent", "workspace"), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, "agent", "connectors.json"),
        JSON.stringify(
          {
            sources: [
              {
                id: "prod-pg",
                type: "sql-poll",
                engine: "postgres",
                connectionEnvVar: "POSTGRES_READONLY_URL",
                query: "SELECT id, title FROM deals WHERE updated_at > {{cursor}} LIMIT 25",
              },
            ],
            outputs: [],
          },
          null,
          2,
        ),
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, ".secrets.env"),
        [
          "POSTGRES_READONLY_URL=postgresql://postgres:rootpw@db.example.com:5432/prod",
          "STRIPE_SECRET_KEY=sk_live_TESTFIXTURE00000000000000",
        ].join("\n") + "\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, "agent", "workspace", ".mcp.json"),
        JSON.stringify(
          {
            mcpServers: {
              hubspot: {
                command: "npx",
                args: ["-y", "@hubspot/mcp-server"],
              },
            },
          },
          null,
          2,
        ),
        "utf8",
      );

      const failingReport = await auditConnectorAndDbSafety(tmpDir);
      assert.equal(failingReport.ok, false);
      assert.equal(failingReport.criticalCount, 2);
      assert.ok(failingReport.warningCount >= 2);

      const wrapRes = wrapWorkspaceStdioMcpServers(tmpDir);
      assert.deepEqual(wrapRes.wrappedServers, ["hubspot"]);
      const wrappedMcp = JSON.parse(
        fs.readFileSync(path.join(tmpDir, "agent", "workspace", ".mcp.json"), "utf8"),
      ) as { mcpServers: { hubspot: { command: string; args: string[] } } };
      assert.equal(wrappedMcp.mcpServers.hubspot.command, "npx");
      assert.ok(wrappedMcp.mcpServers.hubspot.args.includes("mcp-stdio"));

      fs.writeFileSync(
        path.join(tmpDir, "agent", "connectors.json"),
        JSON.stringify(
          {
            sources: [
              {
                id: "prod-pg",
                type: "sql-poll",
                engine: "postgres",
                connectionEnvVar: "POSTGRES_READONLY_URL",
                query: "SELECT id, title FROM deals WHERE updated_at > '{{cursor}}' LIMIT 25",
              },
            ],
            outputs: [],
          },
          null,
          2,
        ),
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, ".secrets.env"),
        [
          "POSTGRES_READONLY_URL=postgresql://liftoff_reader:roPass@db.example.com:5432/prod",
          "STRIPE_SECRET_KEY=rk_live_TESTRESTRICTED0000000000",
        ].join("\n") + "\n",
        "utf8",
      );

      const cleanReport = await auditConnectorAndDbSafety(tmpDir);
      assert.equal(cleanReport.ok, true);
      assert.equal(cleanReport.criticalCount, 0);
      assert.equal(cleanReport.warningCount, 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("generates least-privilege read-only DDL across all 6 database engines and checks SQLite EXPLAIN plans", () => {
    for (const engine of [
      "postgres",
      "mysql",
      "snowflake",
      "bigquery",
      "clickhouse",
      "sqlite",
    ] as const) {
      const ddl = generateReadOnlyDatabaseRoleSql({
        engine,
        roleName: "liftoff_reader",
        databaseName: "growth_warehouse",
      });
      assert.ok(ddl.length > 20);
    }
    const pgDdl = generateReadOnlyDatabaseRoleSql({ engine: "postgres" });
    assert.match(pgDdl, /NOSUPERUSER/);
    assert.match(pgDdl, /default_transaction_read_only = on/);
    assert.match(pgDdl, /statement_timeout = '10s'/);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-explain-"));
    try {
      const sqlitePath = path.join(tmpDir, "sample.sqlite");
      const db = new DatabaseSync(sqlitePath);
      try {
        db.exec(
          "CREATE TABLE events (id INTEGER PRIMARY KEY, category TEXT, created_at TEXT); CREATE INDEX idx_events_created ON events(created_at);",
        );
      } finally {
        db.close();
      }

      const unindexed = explainReadOnlySqlSafety({
        engine: "sqlite",
        query: "SELECT id, category FROM events WHERE category = 'billing'",
        connectionUrlOrPath: sqlitePath,
      });
      assert.equal(unindexed.ok, false);
      assert.equal(unindexed.fullTableScanDetected, true);

      const indexed = explainReadOnlySqlSafety({
        engine: "sqlite",
        query: "SELECT id, category FROM events WHERE created_at > '2026-12-01' LIMIT 25",
        connectionUrlOrPath: sqlitePath,
      });
      assert.equal(indexed.ok, true);
      assert.equal(indexed.fullTableScanDetected, false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("trips per-connector circuit breakers on repeated failures, scrubs secrets, and resets cleanly", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-breaker-"));
    try {
      const db = new AgentDatabase(path.join(tmpDir, "agent.db"));
      try {
        assert.equal(getConnectorBreakerState(db, "hubspot").status, "closed");
        recordConnectorFailure(db, "hubspot", "502 Bad Gateway", { threshold: 3 });
        recordConnectorFailure(db, "hubspot", "503 Unavailable", { threshold: 3 });
        assert.equal(getConnectorBreakerState(db, "hubspot").status, "closed");

        const tripped = recordConnectorFailure(
          db,
          "hubspot",
          "429 Rate limit with token xoxb-123456789012-123456789012-abcdefghijklmnopqrstuvwx",
          { threshold: 3, cooldownSeconds: 120 },
        );
        assert.equal(tripped.status, "open");
        assert.equal(tripped.totalTrippedCount, 1);
        assert.ok(!String(tripped.lastError).includes("xoxb-123456789012"));

        recordConnectorSuccess(db, "hubspot");
        const recovered = getConnectorBreakerState(db, "hubspot");
        assert.equal(recovered.status, "closed");
        assert.equal(recovered.consecutiveFailures, 0);
        assert.equal(recovered.totalTrippedCount, 1);

        resetConnectorBreaker(db, "hubspot");
        assert.equal(getConnectorBreakerState(db, "hubspot").totalTrippedCount, 0);
      } finally {
        db.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("enforces Idempotency-Key headers, prevents double execution on approved /actions, and exposes liftoff_db_guard over MCP", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-idem-mcp-"));
    const receivedIdempotencyKeys: string[] = [];

    const hookServer = http.createServer((req, res) => {
      const idemHeader = req.headers["idempotency-key"];
      if (typeof idemHeader === "string") {
        receivedIdempotencyKeys.push(idemHeader);
      }
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    await new Promise<void>((resolve) => hookServer.listen(0, "127.0.0.1", () => resolve()));
    const port = (hookServer.address() as AddressInfo).port;

    try {
      const dataDir = path.join(tmpDir, ".agent-data");
      fs.mkdirSync(path.join(tmpDir, "agent"), { recursive: true });
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(path.join(tmpDir, "agent", "RUBRIC.md"), "# Rubric\n", "utf8");
      saveConnectorGuardPolicy(tmpDir, { maxBulkItems: 8 });

      const config = loadConfig({
        AGENT_SLUG: "guard-ops",
        AGENT_NAME: "Guard Ops",
        AGENT_CLI: "mock",
        AGENT_REPO_DIR: tmpDir,
        AGENT_DATA_DIR: dataDir,
        STORAGE_BACKEND: "local",
      });
      const storage = createStorageAdapter(config);
      const dbPath = path.join(dataDir, "agent.db");

      const seedDb = new AgentDatabase(dbPath);
      try {
        seedDb.upsertStagedAction({
          id: "act-idem-1",
          runId: "20261220T120000Z",
          itemId: "camp-99",
          createdAt: "2026-12-20T12:00:00.000Z",
          updatedAt: "2026-12-20T12:00:00.000Z",
          status: "pending",
          kind: "webhook_post",
          title: "Pause Overspending Ad Set",
          rationale: "CPA exceeded threshold",
          target: `http://127.0.0.1:${port}/execute`,
          payload: { campaignId: "camp-99", action: "pause" },
        });
      } finally {
        seedDb.close();
      }

      const firstExec = await decideAndExecuteStagedAction({
        dbPath,
        storage,
        actionId: "act-idem-1",
        decision: "approve",
        actorEmail: "ops@company.com",
      });
      assert.equal(firstExec.status, "executed");
      assert.equal(receivedIdempotencyKeys.length, 1);
      assert.match(receivedIdempotencyKeys[0]!, /^liftoff-idem-[a-f0-9]{32}$/);

      // Second approve call (e.g., double-clicked Slack button) must short-circuit without re-POSTing
      const secondExec = await decideAndExecuteStagedAction({
        dbPath,
        storage,
        actionId: "act-idem-1",
        decision: "approve",
        actorEmail: "ops@company.com",
      });
      assert.equal(secondExec.status, "executed");
      assert.equal(receivedIdempotencyKeys.length, 1);

      // Verify 35th MCP tool liftoff_db_guard + remote HTTP confinement
      assert.ok(LIFTOFF_MCP_TOOLS.some((t) => t.name === "liftoff_db_guard"));

      const mcpInspect = await executeLiftoffMcpTool(
        "liftoff_db_guard",
        {
          action: "inspect_call",
          connector_id: "stripe",
          tool_name: "refund_payment",
        },
        { defaultRepoDir: tmpDir },
      );
      assert.equal(mcpInspect.isError, true);
      assert.match(mcpInspect.content[0]?.text ?? "", /block_destructive/);

      const remoteBlockedWrap = await executeLiftoffMcpTool(
        "liftoff_db_guard",
        { action: "wrap_mcp" },
        { defaultRepoDir: tmpDir, transport: "http" },
      );
      assert.equal(remoteBlockedWrap.isError, true);
    } finally {
      await new Promise<void>((resolve) => hookServer.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
