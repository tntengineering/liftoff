import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  addConnectorPreset,
  DEFAULT_BIGQUERY_MAX_BYTES_BILLED,
  executeReadOnlyBigQueryPoll,
  executeReadOnlySnowflakePoll,
  loadConnectorsConfig,
} from "../src/agent/connectors.ts";
import { loadConfig } from "../src/config.ts";
import {
  loadArtifactAutoSyncConfig,
  replicateArtifactToCloudAgent,
  syncArtifactFromRegisteredUrl,
} from "../src/onboarding/artifact-replicator.ts";
import { detectCustomArtifact } from "../src/server/artifact-host.ts";
import { loadSharedArtifactState } from "../src/server/multiplayer.ts";
import { createStorageAdapter } from "../src/storage/index.ts";

describe("Read-only BigQuery & Snowflake connectors + 1-click Artifact URL Auto-Sync", () => {
  it("enforces maximumBytesBilled and read-only SQL on BigQuery while advancing incremental cursors", async () => {
    let capturedUrl = "";
    let capturedBody: Record<string, unknown> = {};

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          jobComplete: true,
          cacheHit: false,
          totalBytesProcessed: "4194304",
          schema: {
            fields: [
              { name: "id", type: "STRING" },
              { name: "title", type: "STRING" },
              { name: "spend_usd", type: "FLOAT64" },
              { name: "conversions", type: "INT64" },
              { name: "is_flagged", type: "BOOLEAN" },
              { name: "updated_at", type: "STRING" },
            ],
          },
          rows: [
            {
              f: [
                { v: "camp-101" },
                { v: "Brand Search CPA Spike" },
                { v: "1420.55" },
                { v: "14" },
                { v: "true" },
                { v: "2026-12-19T15:00:00Z" },
              ],
            },
            {
              f: [
                { v: "camp-102" },
                { v: "Retargeting Video" },
                { v: "610.00" },
                { v: "22" },
                { v: "false" },
                { v: "2026-12-19T18:30:00Z" },
              ],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const res = await executeReadOnlyBigQueryPoll({
      projectId: "acme-growth-prod",
      datasetId: "paid_media",
      accessToken: "ya29.mock-readonly-token",
      cursorColumn: "updated_at",
      cursorValue: "2026-12-19T00:00:00Z",
      query:
        "SELECT id, title, spend_usd, conversions, is_flagged, updated_at FROM `acme-growth-prod.paid_media.daily_campaigns` WHERE updated_at > @cursor AND updated_at > '{{cursor}}' ORDER BY updated_at DESC LIMIT 25",
      fetchImpl: mockFetch,
    });

    assert.equal(
      capturedUrl,
      "https://bigquery.googleapis.com/bigquery/v2/projects/acme-growth-prod/queries",
    );
    assert.equal(capturedBody.useLegacySql, false);
    assert.equal(capturedBody.maximumBytesBilled, String(DEFAULT_BIGQUERY_MAX_BYTES_BILLED));
    assert.equal(capturedBody.parameterMode, "NAMED");
    assert.equal(res.maxBytesBilled, 1_073_741_824);
    assert.equal(res.totalBytesProcessed, 4_194_304);
    assert.equal(res.rows.length, 2);
    assert.equal(res.rows[0]?.spend_usd, 1420.55);
    assert.equal(res.rows[0]?.conversions, 14);
    assert.equal(res.rows[0]?.is_flagged, true);
    assert.equal(res.nextCursor, "2026-12-19T18:30:00Z");

    // Rejects MERGE, EXPORT DATA, DELETE, and multi-statement queries before any network call
    let networkCalled = false;
    const failFetch: typeof fetch = async () => {
      networkCalled = true;
      throw new Error("Should not hit network");
    };
    for (const badSql of [
      "MERGE `proj.ds.tbl` T USING `proj.ds.src` S ON T.id = S.id WHEN MATCHED THEN DELETE",
      "EXPORT DATA OPTIONS(uri='gs://bucket/*.csv') AS SELECT * FROM `proj.ds.tbl`",
      "DELETE FROM `proj.ds.tbl` WHERE 1=1",
      "SELECT 1; SELECT 2",
    ]) {
      await assert.rejects(() =>
        executeReadOnlyBigQueryPoll({
          projectId: "acme-growth-prod",
          accessToken: "ya29.mock",
          query: badSql,
          fetchImpl: failFetch,
        }),
      );
    }
    assert.equal(networkCalled, false);

    // Surfaces clear scan-cost guardrail error when BigQuery returns bytesBilledLimitExceeded
    await assert.rejects(
      () =>
        executeReadOnlyBigQueryPoll({
          projectId: "acme-growth-prod",
          accessToken: "ya29.mock",
          maxBytesBilled: 50_000_000,
          query: "SELECT id FROM `acme-growth-prod.paid_media.huge_table`",
          fetchImpl: async () =>
            new Response(
              JSON.stringify({
                error: {
                  message: "Query exceeded limit for bytes billed: 50000000.",
                  errors: [{ reason: "bytesBilledLimitExceeded" }],
                },
              }),
              { status: 400, headers: { "Content-Type": "application/json" } },
            ),
        }),
      /scan-cost guardrail blocked query above maximumBytesBilled=50000000/,
    );
  });

  it("executes read-only Snowflake SQL v2 polls with MULTI_STATEMENT_COUNT=1", async () => {
    let capturedPayload: Record<string, unknown> = {};
    const sfRes = await executeReadOnlySnowflakePoll({
      snowflakeAccount: "xy12345.us-east-1",
      warehouse: "COMPUTE_WH",
      accessToken: "sf-oauth-mock",
      cursorColumn: "UPDATED_AT",
      cursorValue: "2026-12-18T00:00:00Z",
      query:
        "SELECT ID, TITLE, SUMMARY, UPDATED_AT FROM ANALYTICS.PUBLIC.SIGNALS WHERE UPDATED_AT > '{{cursor}}'",
      fetchImpl: async (_url, init) => {
        capturedPayload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            resultSetMetaData: {
              rowType: [
                { name: "ID" },
                { name: "TITLE" },
                { name: "SUMMARY" },
                { name: "UPDATED_AT" },
              ],
            },
            data: [["sf-1", "Pipeline Expansion", "Enterprise renewal up 24%", "2026-12-19T12:00:00Z"]],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    });

    assert.deepEqual(capturedPayload.parameters, { MULTI_STATEMENT_COUNT: "1" });
    assert.equal(sfRes.rows.length, 1);
    assert.equal(sfRes.rows[0]?.title, "Pipeline Expansion");
    assert.equal(sfRes.nextCursor, "2026-12-19T12:00:00Z");

    await assert.rejects(() =>
      executeReadOnlySnowflakePoll({
        snowflakeAccount: "xy12345",
        accessToken: "sf-oauth-mock",
        query: "UNDROP TABLE ANALYTICS.PUBLIC.SIGNALS",
      }),
    );
  });

  it("replicates an Artifact URL with --auto-sync, wires BigQuery + ClickUp + Slack, and hot-updates on SHA-256 change", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-artifact-autosync-"));
    try {
      let upstreamCode = `import React from "react";
// Sources: BigQuery revenue table, ClickUp sprint tasks, and Slack digest alerts
export default function WeeklyExecBoard({ data }) {
  return <div><h1>Weekly BigQuery & ClickUp Pulse v1</h1><span>Items: {data?.items?.length ?? 0}</span></div>;
}`;

      const mockArtifactFetch: typeof fetch = async () =>
        new Response(upstreamCode, {
          status: 200,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });

      const artifactUrl =
        "https://gist.githubusercontent.com/example/0123456789abcdef0123456789abcdef/raw/Board.jsx";

      const replicated = await replicateArtifactToCloudAgent({
        repoDir: tmpRepo,
        urlOrPath: artifactUrl,
        autoSync: true,
        fetchImpl: mockArtifactFetch,
      });

      assert.equal(replicated.status, "ok");
      assert.equal(replicated.autoSyncEnabled, true);
      assert.ok(replicated.wiredConnectors.includes("bigquery"));
      assert.ok(replicated.wiredConnectors.includes("clickup"));
      assert.ok(replicated.wiredConnectors.includes("slack-digest"));

      // Also verify addConnectorPreset supports snowflake alongside existing bigquery sql-poll
      addConnectorPreset(tmpRepo, path.join(tmpRepo, "agent", "workspace"), "snowflake");
      const connCfg = loadConnectorsConfig(tmpRepo);
      const bqSource = connCfg.sources.find(
        (s) => s.type === "sql-poll" && s.engine === "bigquery",
      );
      const sfSource = connCfg.sources.find(
        (s) => s.type === "sql-poll" && s.engine === "snowflake",
      );
      assert.ok(bqSource && bqSource.type === "sql-poll");
      assert.equal(bqSource.maxBytesBilled, DEFAULT_BIGQUERY_MAX_BYTES_BILLED);
      assert.ok(sfSource);

      const syncCfg1 = loadArtifactAutoSyncConfig(tmpRepo);
      assert.ok(syncCfg1?.enabled);
      assert.equal(syncCfg1?.syncCount, 1);

      const config = loadConfig({
        AGENT_SLUG: "exec-pulse",
        AGENT_REPO_DIR: tmpRepo,
        AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
        STORAGE_BACKEND: "local",
      });
      const storage = createStorageAdapter(config);

      // 1. No upstream change -> status: "unchanged", changed: false
      const noChange = await syncArtifactFromRegisteredUrl({
        repoDir: tmpRepo,
        config,
        storage,
        fetchImpl: mockArtifactFetch,
      });
      assert.equal(noChange.status, "unchanged");
      assert.equal(noChange.changed, false);

      // 2. Upstream Artifact changes -> hot-updates agent/artifact/ AND SharedArtifactState version history
      upstreamCode = upstreamCode.replace("Pulse v1", "Pulse v2 (Updated KPI)");
      const updated = await syncArtifactFromRegisteredUrl({
        repoDir: tmpRepo,
        config,
        storage,
        fetchImpl: mockArtifactFetch,
      });
      assert.equal(updated.status, "updated");
      assert.equal(updated.changed, true);
      assert.notEqual(updated.sha256, updated.previousSha256);
      assert.ok(updated.versionId);

      const diskArtifact = detectCustomArtifact(tmpRepo);
      assert.ok(diskArtifact?.sourceCode.includes("Pulse v2 (Updated KPI)"));

      const sharedState = await loadSharedArtifactState(storage, config);
      assert.ok(sharedState.active?.code.includes("Pulse v2 (Updated KPI)"));
      assert.equal(loadArtifactAutoSyncConfig(tmpRepo)?.syncCount, 2);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});
