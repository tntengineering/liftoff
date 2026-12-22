import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { z } from "zod";
import {
  assertReadOnlySqlQuery,
  enableMcpPreset,
  saveConnectorsConfig,
} from "../src/agent/connectors.ts";
import { runAgentPipeline } from "../src/agent/pipeline.ts";
import { loadConfig } from "../src/config.ts";
import { syncLocalMcpsToWorkspace } from "../src/mcp/sync-local.ts";
import { verifyInboundWebhookSignature } from "../src/security/webhook-verify.ts";
import { startUiServer } from "../src/server/serve.ts";

describe("Roadmap: Signed Webhooks, Clay, Enterprise/SQL Connectors, and Local-to-Cloud MCP Sync", () => {
  it("verifies HMAC-SHA256, Slack v0, and Stripe v1 signatures and ingests signed Clay webhooks into SQLite", async () => {
    const rawBody = JSON.stringify({
      id: "clay-row-77",
      company_name: "Orbit Logistics",
      summary:
        "Hiring 14 ops leads; urgent RevOps signal. Accidental key sk-ant-api03-1234567890abcdefghijklmnop",
      owner: "ae@example.com",
    });
    const secret = "whsec_test_clay_secret_999";

    // 1. Direct cryptographic unit checks (HMAC-SHA256, Slack v0, Stripe v1, replay rejection)
    const hmacHex = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
    assert.equal(
      verifyInboundWebhookSignature({
        rawBody,
        headers: { "x-clay-signature": `sha256=${hmacHex}` },
        secret,
      }).valid,
      true,
    );
    assert.equal(
      verifyInboundWebhookSignature({
        rawBody: `${rawBody} `,
        headers: { "x-clay-signature": `sha256=${hmacHex}` },
        secret,
      }).valid,
      false,
    );

    const nowSec = 1_750_000_000;
    const slackSig = `v0=${crypto
      .createHmac("sha256", secret)
      .update(`v0:${nowSec}:${rawBody}`, "utf8")
      .digest("hex")}`;
    assert.equal(
      verifyInboundWebhookSignature({
        rawBody,
        headers: {
          "x-slack-signature": slackSig,
          "x-slack-request-timestamp": String(nowSec),
        },
        secret,
        nowEpochSeconds: nowSec + 30,
      }).valid,
      true,
    );
    // Stale timestamp (> 300s) must be rejected to prevent replay attacks
    assert.equal(
      verifyInboundWebhookSignature({
        rawBody,
        headers: {
          "x-slack-signature": slackSig,
          "x-slack-request-timestamp": String(nowSec),
        },
        secret,
        nowEpochSeconds: nowSec + 900,
      }).valid,
      false,
    );

    const stripeSig = crypto
      .createHmac("sha256", secret)
      .update(`${nowSec}.${rawBody}`, "utf8")
      .digest("hex");
    assert.equal(
      verifyInboundWebhookSignature({
        rawBody,
        headers: { "stripe-signature": `t=${nowSec},v1=${stripeSig}` },
        secret,
        nowEpochSeconds: nowSec + 10,
      }).valid,
      true,
    );

    // 2. End-to-end Clay HTTP API push -> /api/webhooks/inbound/clay -> runAgentPipeline
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-clay-webhook-"));
    const prevSecret = process.env.INBOUND_WEBHOOK_SECRET;
    process.env.INBOUND_WEBHOOK_SECRET = secret;

    try {
      const workspaceDir = path.join(tmpRepo, "agent", "workspace");
      fs.mkdirSync(workspaceDir, { recursive: true });
      fs.writeFileSync(path.join(tmpRepo, "agent", "RUBRIC.md"), "# GTM Lead Rubric\n", "utf8");

      const clayMcp = enableMcpPreset(tmpRepo, workspaceDir, "clay");
      assert.equal(clayMcp.preset.id, "clay");

      saveConnectorsConfig(tmpRepo, {
        useSampleSignalsWhenEmpty: false,
        sources: [{ id: "clay", type: "clay", webhookSourceId: "clay" }],
        notifications: [],
      });

      const config = loadConfig({
        AGENT_SLUG: "gtm-clay-agent",
        AGENT_NAME: "GTM Clay Agent",
        AGENT_CLI: "mock",
        AGENT_MODE: "pipeline",
        AGENT_REPO_DIR: tmpRepo,
        AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "token",
        UI_AUTH_TOKEN: "browser-secret-token",
      });

      const ui = await startUiServer({ config, port: 0, host: "127.0.0.1" });
      const baseUrl = `http://127.0.0.1:${ui.port}`;
      try {
        // Unsigned webhook must fail with 401
        const badResp = await fetch(`${baseUrl}/api/webhooks/inbound/clay`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: rawBody,
        });
        assert.equal(badResp.status, 401);

        // Properly signed Clay webhook succeeds with 202 even when UI requires browser auth token
        const okResp = await fetch(`${baseUrl}/api/webhooks/inbound/clay?trigger=1`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Clay-Signature": `sha256=${hmacHex}`,
          },
          body: rawBody,
        });
        assert.equal(okResp.status, 202);
        const ack = z.object({
          accepted: z.boolean(),
          verifiedScheme: z.string(),
          triggeredRun: z.boolean(),
        }).parse(await okResp.json());
        assert.equal(ack.accepted, true);
        assert.equal(ack.verifiedScheme, "hmac-sha256");
        assert.equal(ack.triggeredRun, true);
      } finally {
        await ui.close();
      }

      const runRes = await runAgentPipeline({ config, runId: "20261217T200000Z" });
      assert.equal(runRes.status, "completed");
      assert.equal(runRes.itemsTotal, 1);

      const storedQueue = fs.readFileSync(
        path.join(config.dataDir, "inbound-webhooks", "clay.jsonl"),
        "utf8",
      );
      assert.ok(storedQueue.includes("Orbit Logistics"));
      assert.ok(!storedQueue.includes("sk-ant-api03-"));
    } finally {
      if (prevSecret === undefined) delete process.env.INBOUND_WEBHOOK_SECRET;
      else process.env.INBOUND_WEBHOOK_SECRET = prevSecret;
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it("enforces read-only SQL guard and polls Gmail, Outlook, Zendesk, ServiceNow, and SQLite sources", async () => {
    // 1. Read-only SQL guard checks
    assert.ok(assertReadOnlySqlQuery("SELECT id, title FROM accounts WHERE active = 1;").startsWith("SELECT"));
    assert.ok(assertReadOnlySqlQuery("WITH vip AS (SELECT * FROM deals) SELECT * FROM vip").startsWith("WITH"));
    assert.throws(() => assertReadOnlySqlQuery("DELETE FROM accounts"));
    assert.throws(() => assertReadOnlySqlQuery("SELECT 1; DROP TABLE accounts"));
    assert.throws(() => assertReadOnlySqlQuery("UPDATE accounts SET arr = 0"));
    assert.throws(() => assertReadOnlySqlQuery("PRAGMA writable_schema = 1"));

    // 2. Prepare external read-only SQLite warehouse + mocked Gmail / M365 / Zendesk / ServiceNow server
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-enterprise-connectors-"));
    const warehousePath = path.join(tmpRepo, "warehouse.sqlite");
    const whDb = new DatabaseSync(warehousePath);
    whDb.exec(`
      CREATE TABLE renewals (id TEXT PRIMARY KEY, title TEXT, summary TEXT, owner TEXT, arr INTEGER);
      INSERT INTO renewals VALUES ('ren-1', 'GlobalCorp Enterprise Renewal', 'Urgent renewal in 14 days ($120k ARR)', 'csm@example.com', 120000);
    `);
    whDb.close();

    const mockApi = http.createServer((req, res) => {
      const u = req.url ?? "/";
      res.setHeader("Content-Type", "application/json");

      if (u.startsWith("/gmail/v1/users/me/messages?")) {
        res.end(JSON.stringify({ messages: [{ id: "gm-101" }] }));
        return;
      }
      if (u.startsWith("/gmail/v1/users/me/messages/gm-101")) {
        res.end(
          JSON.stringify({
            id: "gm-101",
            snippet: "Urgent contract redlines attached for Friday sign-off.",
            internalDate: String(Date.now()),
            payload: {
              headers: [
                { name: "Subject", value: "Contract Redlines: Urgent" },
                { name: "From", value: "legal@client.example" },
              ],
            },
          }),
        );
        return;
      }
      if (u.startsWith("/v1.0/me/messages")) {
        res.end(
          JSON.stringify({
            value: [
              {
                id: "msgA1",
                subject: "Production SLA alert from Azure",
                bodyPreview: "Latency exceeded threshold in eastus2.",
                receivedDateTime: "2026-12-17T19:00:00Z",
                from: { emailAddress: { address: "alerts@microsoft.example" } },
              },
            ],
          }),
        );
        return;
      }
      if (u.startsWith("/api/v2/search.json")) {
        res.end(
          JSON.stringify({
            results: [
              {
                id: 501,
                subject: "SSO login failing for EU workspace",
                description: "Multiple enterprise seats blocked on SAML callback.",
                status: "open",
                updated_at: "2026-12-17T19:15:00Z",
              },
            ],
          }),
        );
        return;
      }
      if (u.startsWith("/api/now/table/incident")) {
        res.end(
          JSON.stringify({
            result: [
              {
                number: "INC00912",
                short_description: "VPN gateway packet loss",
                description: "Primary tunnel degraded; failover active.",
                state: "2",
                sys_updated_on: "2026-12-17T19:30:00Z",
              },
            ],
          }),
        );
        return;
      }

      res.statusCode = 404;
      res.end(JSON.stringify({ error: "not found" }));
    });

    await new Promise<void>((resolve) => mockApi.listen(0, "127.0.0.1", resolve));
    const port = (mockApi.address() as AddressInfo).port;
    const apiBase = `http://127.0.0.1:${port}`;

    const envKeys = {
      GMAIL_API_BASE_URL: apiBase,
      GMAIL_ACCESS_TOKEN: "ya29.test-gmail",
      MS_GRAPH_BASE_URL: apiBase,
      MS_GRAPH_ACCESS_TOKEN: "eyJ.test-msgraph",
      ZENDESK_BASE_URL: apiBase,
      ZENDESK_EMAIL: "support@example.com",
      ZENDESK_API_TOKEN: "zd-test-token",
      SERVICENOW_INSTANCE_URL: apiBase,
      SERVICENOW_TOKEN: "snow-test-token",
    };
    const prevEnv: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(envKeys)) {
      prevEnv[k] = process.env[k];
      process.env[k] = v;
    }

    try {
      fs.mkdirSync(path.join(tmpRepo, "agent", "workspace"), { recursive: true });
      fs.writeFileSync(path.join(tmpRepo, "agent", "RUBRIC.md"), "# Unified Triage\n", "utf8");

      saveConnectorsConfig(tmpRepo, {
        useSampleSignalsWhenEmpty: false,
        sources: [
          { id: "vip-gmail", type: "gmail" },
          { id: "ops-outlook", type: "outlook" },
          { id: "tier2-zendesk", type: "zendesk" },
          { id: "it-servicenow", type: "servicenow" },
          {
            id: "warehouse-renewals",
            type: "sql-poll",
            engine: "sqlite",
            sqlitePath: warehousePath,
            query: "SELECT id, title, summary, owner FROM renewals WHERE arr >= 100000",
          },
        ],
        notifications: [],
      });

      const config = loadConfig({
        AGENT_SLUG: "unified-enterprise",
        AGENT_CLI: "mock",
        AGENT_MODE: "pipeline",
        AGENT_REPO_DIR: tmpRepo,
        AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
        STORAGE_BACKEND: "local",
        UI_ENABLED: "false",
      });

      const runRes = await runAgentPipeline({ config, runId: "20261217T210000Z" });
      assert.equal(runRes.status, "completed");
      assert.equal(runRes.itemsTotal, 5);
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      await new Promise<void>((resolve) => mockApi.close(() => resolve()));
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it("shares local Claude & Codex MCP connectors into agent/workspace/.mcp.json while scrubbing raw API keys", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-sync-local-mcps-"));
    const fakeHome = path.join(tmpRoot, "home");
    const repoDir = path.join(tmpRoot, "repo");
    const workspaceDir = path.join(repoDir, "agent", "workspace");
    fs.mkdirSync(path.join(fakeHome, ".codex"), { recursive: true });
    fs.mkdirSync(repoDir, { recursive: true });

    try {
      // Simulate local Claude Code ~/.claude.json with Clay stdio MCP, Stripe remote HTTP MCP, and circular liftoff MCP
      fs.writeFileSync(
        path.join(fakeHome, ".claude.json"),
        JSON.stringify(
          {
            mcpServers: {
              clay: {
                command: "npx",
                args: ["-y", "@clayhq/clay-mcp"],
                env: {
                  CLAY_API_KEY: "sk-clay-real-secret-value-12345",
                },
              },
              stripe: {
                type: "http",
                url: "https://mcp.stripe.com/v1/sse",
                headers: {
                  Authorization: "Bearer rk_live_real_stripe_secret_98765",
                },
              },
              liftoff: {
                command: "node",
                args: ["--experimental-strip-types", "/path/to/src/cli.ts", "mcp"],
              },
            },
          },
          null,
          2,
        ),
        "utf8",
      );

      // Simulate local OpenAI Codex ~/.codex/config.toml with HubSpot MCP
      fs.writeFileSync(
        path.join(fakeHome, ".codex", "config.toml"),
        [
          '[mcp_servers.hubspot]',
          'command = "npx"',
          'args = ["-y", "@hubspot/mcp-server"]',
          "",
          "[mcp_servers.hubspot.env]",
          'PRIVATE_APP_ACCESS_TOKEN = "pat-na1-real-hubspot-secret"',
          "",
        ].join("\n"),
        "utf8",
      );

      const synced = syncLocalMcpsToWorkspace({
        repoDir,
        workspaceDir,
        homeDir: fakeHome,
      });

      assert.equal(synced.importedServers.length, 3);
      assert.deepEqual(
        synced.importedServers.map((s) => s.name).sort(),
        ["clay", "hubspot", "stripe"],
      );
      assert.equal(synced.skippedServers.length, 1);
      assert.equal(synced.skippedServers[0]?.name, "liftoff");

      const writtenMcpRaw = fs.readFileSync(synced.mcpJsonPath, "utf8");
      // Raw secrets MUST NEVER appear in agent/workspace/.mcp.json
      assert.ok(!writtenMcpRaw.includes("sk-clay-real-secret-value-12345"));
      assert.ok(!writtenMcpRaw.includes("rk_live_real_stripe_secret_98765"));
      assert.ok(!writtenMcpRaw.includes("pat-na1-real-hubspot-secret"));

      // Placeholders ARE written cleanly for cloud runtime injection
      assert.ok(writtenMcpRaw.includes("${CLAY_API_KEY}"));
      assert.ok(writtenMcpRaw.includes("Bearer ${STRIPE_AUTHORIZATION}"));
      assert.ok(writtenMcpRaw.includes("${PRIVATE_APP_ACCESS_TOKEN}"));

      // Extracted secrets are staged in gitignored .secrets.env
      assert.ok(synced.secretsEnvPath && fs.existsSync(synced.secretsEnvPath));
      const secretsEnv = fs.readFileSync(synced.secretsEnvPath!, "utf8");
      assert.ok(secretsEnv.includes("sk-clay-real-secret-value-12345"));
      assert.ok(secretsEnv.includes("rk_live_real_stripe_secret_98765"));
      assert.ok(secretsEnv.includes("pat-na1-real-hubspot-secret"));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
