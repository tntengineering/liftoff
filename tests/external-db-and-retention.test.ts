import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.ts";
import { AgentDatabase, type AgentItemRecord, type RunRecord } from "../src/storage/db.ts";
import {
  describeDatabaseRetention,
  normalizeTursoPipelineUrl,
  syncSnapshotToExternalDb,
} from "../src/storage/external-db.ts";

describe("Persistent SQLite memory, configurable backup archives, and Postgres / Turso / MySQL sync", () => {
  it("retains older-than-90-day rows in SQLite with no forced cutoff and supports BACKUP_RETENTION_DAYS=0", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-retention-"));
    try {
      const db = new AgentDatabase(path.join(tmpDir, "agent.db"));
      const oldRun: RunRecord = {
        runId: "run-400-days-ago",
        startedAt: "2024-01-10T07:00:00.000Z",
        finishedAt: "2024-01-10T07:01:00.000Z",
        status: "completed",
        cli: "claude",
        mode: "hybrid",
        itemsTotal: 1,
        itemsActionRequired: 1,
        summaryMarkdown: "Historical run preserved indefinitely.",
        metrics: { evaluated: 1 },
        data: {},
      };
      const oldItem: AgentItemRecord = {
        runId: oldRun.runId,
        itemId: "sig-historic-1",
        title: "Year-old benchmark item",
        source: "github",
        status: "open",
        priority: "high",
        actionRequired: true,
        nextStep: "Verify archive query",
        owner: "@maya",
        summary: "Still queryable in SQLite well past 90 days.",
        citations: ["ev-hist-1"],
        raw: {},
        updatedAt: "2024-01-10T07:01:00.000Z",
      };
      db.recordRun(oldRun, [oldItem]);
      const runs = db.listRuns(10);
      assert.equal(runs.length, 1);
      assert.equal(runs[0]!.runId, "run-400-days-ago");
      db.close();

      const unlimitedCfg = loadConfig({
        AGENT_REPO_DIR: tmpDir,
        BACKUP_RETENTION_DAYS: "unlimited",
        EXTERNAL_DB_URL: "postgresql://reader:secretpass123@db.example.com:5432/liftoff",
      });
      assert.equal(unlimitedCfg.storage.backupRetentionDays, 0);
      assert.equal(unlimitedCfg.database.externalEngine, "postgres");

      const summary = describeDatabaseRetention(unlimitedCfg);
      assert.match(summary.rowRetention, /Persistent/);
      assert.match(summary.backupRetention, /No auto-expiration/);
      assert.match(summary.externalMirror, /PostgreSQL/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("generates idempotent PostgreSQL and MySQL DDL + upsert SQL scripts in dryRun mode", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-ext-sql-"));
    try {
      const sampleRun: RunRecord = {
        runId: "run-pg-1",
        startedAt: "2026-12-18T12:00:00.000Z",
        finishedAt: "2026-12-18T12:00:09.000Z",
        status: "completed",
        cli: "codex",
        mode: "hybrid",
        itemsTotal: 1,
        itemsActionRequired: 1,
        summaryMarkdown: "Evaluated O'Reilly partner webhook.",
        metrics: { cacheHits: 3 },
        data: {},
      };
      const sampleItem: AgentItemRecord = {
        runId: "run-pg-1",
        itemId: "sig-pg-1",
        title: "O'Reilly webhook latency",
        source: "stripe",
        status: "open",
        priority: "critical",
        actionRequired: true,
        nextStep: "Inspect endpoint",
        owner: "@maya",
        summary: "p99 rose above 2s",
        citations: ["ev-1"],
        raw: {},
        updatedAt: "2026-12-18T12:00:09.000Z",
      };

      const pgConfig = loadConfig({
        AGENT_REPO_DIR: tmpDir,
        AGENT_SLUG: "ops-radar",
        EXTERNAL_DB_ENGINE: "postgres",
        EXTERNAL_DB_URL: "postgresql://app:pass123456@ep-cool.us-east-2.aws.neon.tech/liftoff",
      });
      const pgRes = await syncSnapshotToExternalDb({
        config: pgConfig,
        runs: [sampleRun],
        items: [sampleItem],
        annotations: [],
        learnedRules: [],
        dryRun: true,
      });
      assert.equal(pgRes.enabled, true);
      assert.equal(pgRes.engine, "postgres");
      assert.equal(pgRes.runsSynced, 1);
      assert.equal(pgRes.itemsSynced, 1);
      assert.ok(pgRes.sqlPreview?.includes("ON CONFLICT (agent_slug, run_id) DO UPDATE"));
      assert.ok(pgRes.sqlPreview?.includes("O''Reilly webhook latency"));

      const mysqlConfig = loadConfig({
        AGENT_REPO_DIR: tmpDir,
        AGENT_SLUG: "ops-radar",
        EXTERNAL_DB_ENGINE: "mysql",
        EXTERNAL_DB_URL: "mysql://app:pass123456@db.example.com:3306/liftoff",
      });
      const myRes = await syncSnapshotToExternalDb({
        config: mysqlConfig,
        runs: [sampleRun],
        items: [sampleItem],
        annotations: [],
        learnedRules: [],
        dryRun: true,
      });
      assert.equal(myRes.engine, "mysql");
      assert.ok(myRes.sqlPreview?.includes("ON DUPLICATE KEY UPDATE"));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("syncs runs and items over HTTP to Turso / libSQL (/v2/pipeline) and enforces secret + SSRF gates", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-turso-"));
    let capturedAuth = "";
    let capturedBody = "";

    const server = http.createServer((req, res) => {
      capturedAuth = String(req.headers.authorization ?? "");
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        capturedBody = Buffer.concat(chunks).toString("utf8");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ results: [{ type: "ok" }] }));
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    try {
      const cfg = loadConfig({
        AGENT_REPO_DIR: tmpDir,
        AGENT_SLUG: "turso-agent",
        TURSO_DATABASE_URL: `http://127.0.0.1:${port}`,
        TURSO_AUTH_TOKEN: "turso-test-jwt-token-12345",
      });
      assert.equal(cfg.database.externalEngine, "turso");

      const run: RunRecord = {
        runId: "run-turso-1",
        startedAt: "2026-12-18T14:00:00.000Z",
        finishedAt: "2026-12-18T14:00:05.000Z",
        status: "completed",
        cli: "claude",
        mode: "hybrid",
        itemsTotal: 1,
        itemsActionRequired: 0,
        summaryMarkdown: "Clean Turso sync.",
        metrics: {},
        data: {},
      };
      const res = await syncSnapshotToExternalDb({
        config: cfg,
        runs: [run],
        items: [],
        annotations: [],
        learnedRules: [],
      });
      assert.equal(res.enabled, true);
      assert.equal(res.engine, "turso");
      assert.equal(capturedAuth, "Bearer turso-test-jwt-token-12345");
      const parsedPayload = JSON.parse(capturedBody) as { requests: Array<{ type: string }> };
      assert.ok(parsedPayload.requests.length >= 7);
      assert.equal(parsedPayload.requests.at(-1)?.type, "close");

      // SSRF cloud metadata guard on Turso URL
      assert.throws(
        () => normalizeTursoPipelineUrl("http://169.254.169.254/latest/meta-data"),
        /Blocked SSRF/i,
      );

      // Invariant #3: Outbound secret scanner blocks external DB sync if secret is present
      const fakeKey = ["sk-ant", "api03", "abcdefghijklmnopqrstuvwxyz0123456789ABCDEF"].join("-");
      const taintedRun: RunRecord = {
        ...run,
        summaryMarkdown: `Accidental key ${fakeKey}`,
      };
      await assert.rejects(
        () =>
          syncSnapshotToExternalDb({
            config: cfg,
            runs: [taintedRun],
            items: [],
            annotations: [],
            learnedRules: [],
            dryRun: true,
          }),
        /Blocked external database sync/i,
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
