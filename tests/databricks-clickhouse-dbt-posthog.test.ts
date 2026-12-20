import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  addConnectorPreset,
  enableMcpPreset,
  executeReadOnlyClickHousePoll,
  executeReadOnlyDatabricksPoll,
  executeReadOnlyDbtPoll,
  executeReadOnlyPostHogPoll,
  loadConnectorsConfig,
} from "../src/agent/connectors.ts";
import { buildSubscriptionSafeEnv } from "../src/cli-runner/executor.ts";
import { inferConnectorsFromArtifactCode } from "../src/onboarding/artifact-replicator.ts";

describe("Zero-dependency Databricks, ClickHouse, dbt, and PostHog connectors", () => {
  it("executes read-only Databricks Unity Catalog SQL with 1 GiB byte_limit and blocks mutating SQL", async () => {
    await assert.rejects(
      () =>
        executeReadOnlyDatabricksPoll({
          query: "DROP TABLE main.analytics.signals",
          databricksHost: "dbc-test.cloud.databricks.com",
          warehouseId: "wh-123",
          accessToken: "dapi_test_secret_123456",
        }),
      /SELECT|WITH|mutating|DROP/i,
    );

    let capturedUrl = "";
    let capturedBody: Record<string, unknown> = {};
    const res = await executeReadOnlyDatabricksPoll({
      query:
        "SELECT id, title, summary, updated_at FROM main.analytics.signals WHERE updated_at > '{{cursor}}' ORDER BY updated_at ASC LIMIT 10",
      databricksHost: "dbc-test.cloud.databricks.com",
      warehouseId: "wh-123",
      catalog: "main",
      schema: "analytics",
      accessToken: "dapi_test_secret_123456",
      cursorColumn: "updated_at",
      cursorValue: "2026-12-19T00:00:00Z",
      fetchImpl: async (input, init) => {
        capturedUrl = String(input);
        capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            status: { state: "SUCCEEDED" },
            manifest: {
              schema: {
                columns: [
                  { name: "ID" },
                  { name: "TITLE" },
                  { name: "SUMMARY" },
                  { name: "UPDATED_AT" },
                ],
              },
            },
            result: {
              data_array: [
                ["dbx-1", "Enterprise churn risk", "ARR cohort dropped 14%", "2026-12-20T01:00:00Z"],
              ],
            },
          }),
          { status: 200 },
        );
      },
    });

    assert.equal(capturedUrl, "https://dbc-test.cloud.databricks.com/api/2.0/sql/statements");
    assert.equal(capturedBody.warehouse_id, "wh-123");
    assert.equal(capturedBody.byte_limit, 1_073_741_824);
    assert.equal(capturedBody.catalog, "main");
    assert.equal(res.rows.length, 1);
    assert.equal(res.rows[0]?.id, "dbx-1");
    assert.equal(res.nextCursor, "2026-12-20T01:00:00Z");
  });

  it("enforces readonly=1 and max_bytes_to_read on ClickHouse HTTP queries and surfaces scan-cap blocks", async () => {
    let seenParams: URLSearchParams | undefined;
    const chRes = await executeReadOnlyClickHousePoll({
      query: "SELECT id, title, summary, updated_at FROM events_signals LIMIT 5",
      clickhouseUrl: "https://ch.example.clickhouse.cloud:8443",
      clickhouseUser: "readonly_bot",
      password: "ch_secret_password_9988",
      database: "telemetry",
      cursorColumn: "updated_at",
      fetchImpl: async (input) => {
        seenParams = new URL(String(input)).searchParams;
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "ch-101",
                title: "Ad impression latency spike",
                summary: "p99 > 840ms in us-east",
                updated_at: "2026-12-20T01:30:00Z",
              },
            ],
            statistics: { bytes_read: 524288 },
          }),
          { status: 200 },
        );
      },
    });

    assert.equal(seenParams?.get("readonly"), "1");
    assert.equal(seenParams?.get("max_bytes_to_read"), "1073741824");
    assert.equal(seenParams?.get("database"), "telemetry");
    assert.equal(chRes.rows[0]?.id, "ch-101");
    assert.equal(chRes.bytesRead, 524288);
    assert.equal(chRes.nextCursor, "2026-12-20T01:30:00Z");

    await assert.rejects(
      () =>
        executeReadOnlyClickHousePoll({
          query: "SELECT id FROM events_signals",
          clickhouseUrl: "https://ch.example.clickhouse.cloud:8443",
          fetchImpl: async () =>
            new Response("Code: 158. DB::Exception: Limit for bytes to read exceeded (MAX_BYTES_TO_READ)", {
              status: 500,
            }),
        }),
      /ClickHouse scan-cost guardrail blocked query/i,
    );
  });

  it("runs dbt upstream freshness circuit-breaker (local manifest/run_results + dbt Cloud + MetricFlow Semantic Layer)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-dbt-test-"));
    try {
      const targetDir = path.join(tmpDir, "target");
      fs.mkdirSync(targetDir, { recursive: true });
      fs.writeFileSync(
        path.join(targetDir, "manifest.json"),
        JSON.stringify({
          nodes: {
            "model.growth.fct_ad_spend": { name: "fct_ad_spend", description: "Daily ad spend mart" },
          },
          metrics: {
            "metric.growth.roas": {
              name: "roas",
              label: "Blended ROAS",
              description: "Finance-approved net revenue divided by ad spend",
            },
          },
        }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(targetDir, "run_results.json"),
        JSON.stringify({
          metadata: { generated_at: "2026-12-20T04:15:00Z" },
          results: [
            {
              unique_id: "model.growth.fct_ad_spend",
              status: "error",
              message: "Upstream Fivetran source table empty",
            },
          ],
        }),
        "utf8",
      );

      const encodedTable = Buffer.from(
        JSON.stringify({ data: [{ metric_time__day: "2026-12-20", roas: 3.42 }] }),
        "utf8",
      ).toString("base64");

      const dbtSummary = await executeReadOnlyDbtPoll({
        sourceId: "dbt-growth",
        repoDir: tmpDir,
        manifestPath: "./target/manifest.json",
        accountId: "9911",
        environmentId: "7722",
        apiToken: "dbtc_secret_service_token_12345",
        metrics: ["roas"],
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.includes("/api/v2/accounts/9911/runs/")) {
            return new Response(
              JSON.stringify({
                data: [
                  {
                    id: 4821,
                    job_id: 301,
                    status_humanized: "Error",
                    is_error: true,
                    finished_at: "2026-12-20T04:20:00Z",
                    status_message: "dbt build failed on fct_ad_spend",
                  },
                ],
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              data: {
                createQuery: { queryId: "q-sl-1" },
                query: { status: "SUCCESSFUL", jsonResult: encodedTable },
              },
            }),
            { status: 200 },
          );
        },
      });

      assert.equal(dbtSummary.upstreamHealthy, false);
      assert.equal(dbtSummary.failedOrStaleCount, 2);
      assert.ok(dbtSummary.governedMetricCount >= 2);
      assert.ok(dbtSummary.items.some((i) => i.title.includes("[CIRCUIT BREAKER]")));
      assert.ok(dbtSummary.items.some((i) => i.status === "upstream_stale_warning"));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("polls PostHog HogQL in read-only mode, wires official PostHog MCP preset, and strips new warehouse tokens from child CLIs", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-posthog-test-"));
    try {
      const phRes = await executeReadOnlyPostHogPoll({
        query:
          "SELECT uuid AS id, event AS title, timestamp AS updated_at FROM events WHERE event = '$pageview' LIMIT 5",
        projectId: "48120",
        apiKey: "phx_personal_secret_token_abcdef12345",
        cursorColumn: "updated_at",
        fetchImpl: async (_input, init) => {
          const parsed = JSON.parse(String(init?.body ?? "{}")) as {
            query?: { kind?: string; query?: string };
          };
          assert.equal(parsed.query?.kind, "HogQLQuery");
          return new Response(
            JSON.stringify({
              columns: ["id", "title", "updated_at"],
              results: [["ph-evt-1", "$pageview", "2026-12-20T05:00:00Z"]],
            }),
            { status: 200 },
          );
        },
      });
      assert.equal(phRes.rows.length, 1);
      assert.equal(phRes.rows[0]?.id, "ph-evt-1");
      assert.equal(phRes.nextCursor, "2026-12-20T05:00:00Z");

      // Verify zero-code presets + official PostHog MCP preset + Artifact detector
      const wsDir = path.join(tmpRepo, "agent", "workspace");
      for (const provider of ["databricks", "clickhouse", "dbt", "posthog"] as const) {
        addConnectorPreset(tmpRepo, wsDir, provider);
      }
      const cfg = loadConnectorsConfig(tmpRepo);
      assert.equal(cfg.sources.length, 4);

      const mcpInstalled = enableMcpPreset(tmpRepo, wsDir, "posthog");
      assert.ok(fs.readFileSync(mcpInstalled.mcpJsonPath, "utf8").includes("https://mcp.posthog.com/mcp"));

      const hints = inferConnectorsFromArtifactCode(
        "const u = 'https://dbc-1.cloud.databricks.com'; const ch = 'clickhouse.cloud'; const d = 'getdbt.com'; const p = 'posthog.com';",
      );
      const hintIds = new Set(hints.map((h) => h.id));
      assert.ok(hintIds.has("databricks"));
      assert.ok(hintIds.has("clickhouse"));
      assert.ok(hintIds.has("dbt"));
      assert.ok(hintIds.has("posthog"));

      const childEnv = buildSubscriptionSafeEnv({
        PATH: "/usr/bin",
        DATABRICKS_TOKEN: "dapi_strip",
        CLICKHOUSE_PASSWORD: "ch_strip",
        DBT_SERVICE_TOKEN: "dbtc_strip",
        POSTHOG_PERSONAL_API_KEY: "phx_strip",
      });
      assert.equal(childEnv.DATABRICKS_TOKEN, undefined);
      assert.equal(childEnv.CLICKHOUSE_PASSWORD, undefined);
      assert.equal(childEnv.DBT_SERVICE_TOKEN, undefined);
      assert.equal(childEnv.POSTHOG_PERSONAL_API_KEY, undefined);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});
