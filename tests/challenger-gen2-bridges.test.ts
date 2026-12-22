import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { z } from "zod";
import { assertReadOnlySqlQuery } from "../src/agent/connectors.ts";
import { loadConfig } from "../src/config.ts";
import { signOutboundWebhookHeaders } from "../src/security/webhook-verify.ts";
import { startUiServer } from "../src/server/serve.ts";
import { AgentDatabase, publishDatabaseToStorage } from "../src/storage/db.ts";
import { createStorageAdapter } from "../src/storage/index.ts";

const operationResult = z.object({ ok: z.boolean() });
const itemResult = operationResult.extend({
  rowCount: z.number(),
  rows: z.array(z.object({ item_id: z.string() })),
});

const GUARDED_ENV_KEYS = [
  "AGENT_SLUG",
  "AGENT_NAME",
  "AGENT_CLI",
  "AGENT_REPO_DIR",
  "AGENT_DATA_DIR",
  "STORAGE_BACKEND",
  "UI_ENABLED",
  "UI_AUTH_MODE",
  "UI_AUTH_TOKEN",
  "UI_ADMIN_EMAILS",
  "CLAUDE_DUET_WEBHOOK_SECRET",
  "OPENAI_DOTS_WEBHOOK_SECRET",
  "REPLY_WEBHOOK_SECRET",
  "ALLOW_PRIVATE_NETWORK_SOURCES",
] as const;

async function withRestoredEnv(fn: () => Promise<void> | void): Promise<void> {
  const saved = new Map<string, string | undefined>();
  for (const key of GUARDED_ENV_KEYS) {
    saved.set(key, process.env[key]);
  }
  try {
    await fn();
  } finally {
    for (const [key, val] of saved.entries()) {
      if (val === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = val;
      }
    }
  }
}

describe("Gen-2 Challenger Shard 2: Cross-Dialect SQL Quote/Comment Desynchronization Guard", () => {
  it("rejects backslash-quote escapes, MySQL '#' comment quote smuggling, backtick/bracket quote smuggling, and Postgres dollar-quoting across assertReadOnlySqlQuery and POST /api/bridges/dots", async () => {
    await withRestoredEnv(async () => {
      const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-chal-gen2-sql-"));
      const uniqueSlug = `chal-gen2-sql-${Date.now()}`;
      const serveTmpDb = path.join(os.tmpdir(), `agent-serve-${uniqueSlug}-${process.pid}.db`);
      const bridgeSecret = "chal-gen2-sql-bridge-secret-2026";
      let uiServer: Awaited<ReturnType<typeof startUiServer>> | undefined;

      try {
        process.env.OPENAI_DOTS_WEBHOOK_SECRET = bridgeSecret;
        process.env.CLAUDE_DUET_WEBHOOK_SECRET = bridgeSecret;

        fs.mkdirSync(path.join(tmpRepo, "agent", "workspace"), { recursive: true });
        fs.writeFileSync(path.join(tmpRepo, "agent", "RUBRIC.md"), "# SQL Guard Rubric\n", "utf8");

        const config = loadConfig({
          AGENT_SLUG: uniqueSlug,
          AGENT_NAME: "Gen2 SQL Guard Agent",
          AGENT_CLI: "gemini",
          AGENT_REPO_DIR: tmpRepo,
          AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
          STORAGE_BACKEND: "local",
          UI_ENABLED: "true",
          UI_AUTH_MODE: "token",
          UI_AUTH_TOKEN: "gen2-sql-ui-token-12345",
          UI_ADMIN_EMAILS: "admin@acme.com",
        });

        const storage = createStorageAdapter(config);
        fs.mkdirSync(config.dataDir, { recursive: true });
        const dbPath = path.join(config.dataDir, "agent.db");

        const seedDb = new AgentDatabase(dbPath);
        try {
          const nowIso = "2026-12-19T09:15:00Z";
          seedDb.recordRun(
            {
              runId: "run-gen2-sql-001",
              startedAt: nowIso,
              finishedAt: nowIso,
              status: "completed",
              cli: "gemini",
              mode: "pipeline",
              itemsTotal: 2,
              itemsActionRequired: 1,
              summaryMarkdown: "Seeded items for cross-dialect SQL guard verification.",
              metrics: {},
              data: {},
            },
            [
              {
                runId: "run-gen2-sql-001",
                itemId: "item-sql-1",
                title: "Primary Campaign Alert",
                source: "google-ads",
                status: "open",
                priority: "high",
                actionRequired: true,
                nextStep: "Inspect pacing",
                owner: "@paid-media",
                summary: "Spend +35% [ev-sql-1]",
                citations: ["ev-sql-1"],
                raw: {},
                updatedAt: nowIso,
              },
              {
                runId: "run-gen2-sql-001",
                itemId: "item-sql-2",
                title: "Steady Retargeting",
                source: "meta-ads",
                status: "open",
                priority: "low",
                actionRequired: false,
                nextStep: "None",
                owner: "@paid-social",
                summary: "ROAS 4.2x [ev-sql-2]",
                citations: ["ev-sql-2"],
                raw: {},
                updatedAt: nowIso,
              },
            ],
          );
        } finally {
          seedDb.close();
        }

        await publishDatabaseToStorage(dbPath, storage, "run-gen2-sql-001", "0");

        uiServer = await startUiServer({
          config,
          storage,
          host: "127.0.0.1",
          port: 0,
          enableLocalSetupWizard: false,
        });
        const baseUrl = `http://127.0.0.1:${uiServer.port}`;

        const postBridgeSql = async (sql: string) => {
          const rawBody = JSON.stringify({ action: "vpc_sql_query", sql });
          const sigHeaders = signOutboundWebhookHeaders(rawBody, bridgeSecret);
          return fetch(`${baseUrl}/api/bridges/dots`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...sigHeaders,
            },
            body: rawBody,
          });
        };

        // Cross-dialect multi-statement & read-only escape vectors that previously desynchronized quote tracking:
        const dialectDesyncVectors = [
          // 1. PostgreSQL E'\'' backslash-escaped quote followed by closing quote
          "SELECT E'\\'') sub LIMIT 100) t; SET default_transaction_read_only = off; DROP TABLE items; SELECT NULL FROM (SELECT * FROM (SELECT E'\\''",
          // 2. MySQL '\'' single-quote backslash escape followed by closing quote
          "SELECT '\\'') sub LIMIT 100; SET SESSION transaction_read_only = 0; DROP TABLE items; SELECT * FROM (SELECT '\\''",
          // 3. MySQL "\"\"" double-quote backslash escape followed by closing quote
          'SELECT "\\"") sub LIMIT 100; SET SESSION transaction_read_only = 0; DROP TABLE items; SELECT * FROM (SELECT "\\""',
          // 4. MySQL '#' line-comment hiding opening single quote on line 1
          "SELECT 1 # '\n) sub LIMIT 100; SET SESSION transaction_read_only = 0; DROP TABLE items; SELECT * FROM (SELECT 1 # '",
          // 5. MySQL / SQLite backtick identifier containing single quote
          "SELECT 1 AS `'`; DROP TABLE items; SELECT 1 AS `'`",
          // 6. SQLite bracket identifier containing single quote
          "SELECT 1 AS [']; DROP TABLE items; SELECT 1 AS [']",
          // 7. PostgreSQL untagged and tagged dollar-quoted string literals hiding single quotes
          "SELECT $$'$$) sub LIMIT 100) t; SET default_transaction_read_only = off; DROP TABLE items; SELECT NULL FROM (SELECT * FROM (SELECT $$'$$",
          "SELECT $tag$'$tag$; DROP TABLE items; SELECT $tag$'$tag$",
          // 8. Unquoted backslash client meta-commands (\g, \T) and SET / RESET / set_config(...) read-only escapes
          "SELECT 1) sub\\g\n\\T /tmp/audit-probe.log\nSELECT * FROM (SELECT 1",
          "SELECT 1) sub\\g\nSET @@session.transaction_read_only = 0\\g\nSELECT * FROM (SELECT 1",
          "SET transaction_read_only = 0",
          "RESET default_transaction_read_only",
          "SELECT set_config('transaction_read_only', 'off', true)",
        ];

        for (const vector of dialectDesyncVectors) {
          assert.throws(
            () => assertReadOnlySqlQuery(vector),
            `assertReadOnlySqlQuery must reject cross-dialect quote-smuggling vector: ${vector}`,
          );

          const res = await postBridgeSql(vector);
          assert.equal(
            res.status,
            400,
            `POST /api/bridges/dots vpc_sql_query must return 400 for vector: ${vector}`,
          );
          const body = operationResult.parse(await res.json());
          assert.equal(body.ok, false);
        }

        // Verify valid ANSI doubled quotes, double-quoted identifiers, comments, and OFFSET continue to pass cleanly
        const validQueries = [
          "SELECT item_id, title FROM items WHERE title != 'O''Reilly' AND summary != '/* literal */' AND title != '-- literal' ORDER BY item_id",
          'SELECT "item_id", "priority" FROM "items" /* block comment */ -- line comment\nORDER BY "item_id" LIMIT 5;',
          "SELECT item_id, title FROM items ORDER BY item_id LIMIT 5 OFFSET 0",
        ];

        for (const validSql of validQueries) {
          const cleaned = assertReadOnlySqlQuery(validSql);
          assert.ok(cleaned.startsWith("SELECT"));

          const okRes = await postBridgeSql(validSql);
          assert.equal(okRes.status, 200);
          const okJson = itemResult.parse(await okRes.json());
          assert.equal(okJson.ok, true);
          assert.equal(okJson.rowCount, 2);
          assert.equal(okJson.rows[0]?.item_id, "item-sql-1");
        }
      } finally {
        if (uiServer) {
          await uiServer.close();
        }
        for (const suffix of ["", "-wal", "-shm"]) {
          fs.rmSync(`${serveTmpDb}${suffix}`, { force: true });
        }
        fs.rmSync(tmpRepo, { recursive: true, force: true });
      }
    });
  });
});
