import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { z } from "zod";
import {
  deliverConfiguredNotifications, enableMcpPreset, loadConnectorsConfig, retryNotification, saveConnectorsConfig,
} from "../src/agent/connectors.ts";
import { listUnresolvedDeliveries, readDeliveryReport, resolveDelivery } from "../src/agent/delivery.ts";
import { runAgentPipeline } from "../src/agent/pipeline.ts";
import { setSharedTrustDialStage } from "../src/agent/trust-dial.ts";
import { createStorageAdapter, STORAGE_KEYS } from "../src/storage/index.ts";
import { AgentDatabase } from "../src/storage/db.ts";
import { loadConfig } from "../src/config.ts";
import { saveCustomArtifact } from "../src/server/artifact-host.ts";
import { startUiServer } from "../src/server/serve.ts";

describe("Zero-code connectors, outbound notifications, MCP presets, and Claude Artifact hosting", () => {
  it("polls http-json sources, scrubs secrets, dispatches webhooks, enables MCPs, and hosts HTML & React Artifacts", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-connectors-artifact-"));
    const webhookPayloads: Array<Record<string, unknown>> = [];

    const mockExternalApi = http.createServer((req, res) => {
      if (req.method === "GET" && req.url === "/feed") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            data: {
              alerts: [
                {
                  id: "alert-42",
                  headline: "Urgent enterprise renewal blocker",
                  details:
                    "Customer escalation requires immediate action; leaked key sk-ant-api03-1234567890abcdefghijklmnop in logs.",
                },
              ],
            },
          }),
        );
        return;
      }
      if (req.method === "POST" && req.url === "/hook") {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          webhookPayloads.push(
            JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
          );
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ received: true }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mockExternalApi.listen(0, "127.0.0.1", resolve));
    const apiPort = (mockExternalApi.address() as AddressInfo).port;

    try {
      const workspaceDir = path.join(tmpRepo, "agent", "workspace");
      fs.mkdirSync(workspaceDir, { recursive: true });
      fs.writeFileSync(
        path.join(tmpRepo, "agent", "RUBRIC.md"),
        "# Test Rubric\nFlag urgent renewal blockers as high priority.\n",
        "utf8",
      );

      // 1. Enable an official MCP preset with zero code changes
      const mcpRes = enableMcpPreset(tmpRepo, workspaceDir, "hubspot");
      assert.equal(mcpRes.preset.id, "hubspot");
      const mcpJson = z.object({
        mcpServers: z.object({ hubspot: z.object({ args: z.array(z.string()) }) }),
      }).parse(JSON.parse(fs.readFileSync(mcpRes.mcpJsonPath, "utf8")));
      assert.ok(mcpJson.mcpServers.hubspot?.args.includes("@hubspot/mcp-server"));

      // 2. Configure zero-code inbound http-json source + outbound webhook sink
      saveConnectorsConfig(tmpRepo, {
        useSampleSignalsWhenEmpty: false,
        mcpServers: ["hubspot"],
        sources: [
          {
            id: "crm-feed",
            type: "http-json",
            requireSignalRows: true,
            url: `http://127.0.0.1:${apiPort}/feed`,
            itemsPath: "data.alerts",
            idField: "id",
            titleField: "headline",
            textField: "details",
          },
        ],
        notifications: [
          {
            id: "ops-webhook",
            type: "webhook",
            url: `http://127.0.0.1:${apiPort}/hook`,
          },
        ],
      });

      const config = loadConfig({
        AGENT_SLUG: "artifact-ops",
        AGENT_NAME: "Daily Ops Artifact Agent",
        AGENT_CLI: "mock",
        AGENT_MODE: "hybrid",
        AGENT_REPO_DIR: tmpRepo,
        AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "auto",
        UI_LOCAL_DEV_EMAIL: "lead@localhost",
        UI_ADMIN_EMAILS: "lead@localhost",
      });

      const storage = createStorageAdapter(config);
      const dashboard = {
        repoDir: tmpRepo,
        dbPath: path.join(tmpRepo, "dashboard.db"),
        actorEmail: "lead@localhost",
      };
      await setSharedTrustDialStage(storage, { ...dashboard, stage: "shadow" });
      const shadow = await runAgentPipeline({
        config,
        runId: "20261217T110000Z",
      });
      assert.equal(shadow.delivery?.status, "suppressed");
      assert.equal(shadow.delivery?.destinations[0]?.status, "suppressed");
      assert.equal(webhookPayloads.length, 0);
      const saved = new AgentDatabase(path.join(config.dataDir, "agent.db"), { readOnly: true });
      try {
        assert.equal(saved.queryItems({ runId: shadow.runId })[0]?.itemId, "alert-42");
      } finally {
        saved.close();
      }
      await setSharedTrustDialStage(storage, { ...dashboard, stage: "approval" });
      const runRes = await runAgentPipeline({
        config,
        runId: "20261217T120000Z",
      });
      assert.equal(runRes.status, "completed");
      assert.equal(runRes.delivery?.status, "accepted");
      assert.equal(runRes.delivery?.accepted, 1);
      assert.equal(runRes.itemsTotal, 1);

      // Verify outbound webhook received the completed run digest & secret was scrubbed
      assert.equal(webhookPayloads.length, 1);
      const serializedHook = JSON.stringify(webhookPayloads[0]);
      assert.ok(serializedHook.includes("20261217T120000Z"));
      assert.ok(!serializedHook.includes("sk-ant-api03-"));

      // 3. Drop in a single-file React Claude Artifact (.jsx) and verify live hosting
      saveCustomArtifact(tmpRepo, {
        kind: "react",
        code: `import React, { useState } from "react";
export default function RenewalArtifact({ data }) {
  const [filter] = useState("all");
  return <div data-filter={filter}>{data.agentName} ({data.items.length})</div>;
}`,
      });

      const ui = await startUiServer({ config, port: 0, host: "127.0.0.1" });
      const baseUrl = `http://127.0.0.1:${ui.port}`;
      try {
        // Root serves the React Claude Artifact with injected __LIFTOFF_DATA__ and top bar
        const rootResp = await fetch(`${baseUrl}/`);
        assert.equal(rootResp.status, 200);
        const rootHtml = await rootResp.text();
        assert.ok(rootHtml.includes("window.__LIFTOFF_DATA__ ="));
        assert.ok(rootHtml.includes("window.liftoff ="));
        assert.ok(rootHtml.includes("alert-42"));
        assert.ok(rootHtml.includes("const {  useState  } = React;") || rootHtml.includes("useState"));
        assert.ok(rootHtml.includes("liftoff-artifact-bar"));

        // ?chromeless=1 hides the top bar for clean embeds/wallboards
        const chromelessHtml = await (await fetch(`${baseUrl}/?chromeless=1`)).text();
        assert.ok(!chromelessHtml.includes("liftoff-artifact-bar"));
        assert.ok(chromelessHtml.includes("window.__LIFTOFF_DATA__ ="));

        // ?native=1 renders the standard built-in dashboard without deleting the Artifact
        const nativeHtml = await (await fetch(`${baseUrl}/?native=1`)).text();
        assert.ok(!nativeHtml.includes("liftoff-artifact-root"));
        assert.ok(nativeHtml.includes("Daily Ops Artifact Agent"));

        // /api/data returns structured JSON for live polling
        const dataResp = await fetch(`${baseUrl}/api/data`);
        assert.equal(dataResp.status, 200);
        const dataJson = z.object({
          agentName: z.string(),
          run: z.object({ runId: z.string() }),
          items: z.array(z.object({ itemId: z.string() })),
        }).parse(await dataResp.json());
        assert.equal(dataJson.agentName, "Daily Ops Artifact Agent");
        assert.equal(dataJson.run.runId, "20261217T120000Z");
        assert.equal(dataJson.items[0]?.itemId, "alert-42");

        // Switching to a standalone HTML Claude Artifact works immediately with zero restart
        saveCustomArtifact(tmpRepo, {
          kind: "html",
          code: "<!doctype html><html><head><title>Custom</title></head><body><h1>Standalone HTML Artifact</h1></body></html>",
        });
        const htmlArtifactResp = await (await fetch(`${baseUrl}/`)).text();
        assert.ok(htmlArtifactResp.includes("<h1>Standalone HTML Artifact</h1>"));
        assert.ok(htmlArtifactResp.includes("window.__LIFTOFF_DATA__ ="));

        const connectors = loadConnectorsConfig(tmpRepo);
        connectors.notifications.unshift(
          { id: "missing", type: "slack-webhook", webhookEnvVar: "TEST_LIFTOFF_UNSET_WEBHOOK" },
          { id: "rejected", type: "webhook", url: `http://127.0.0.1:${apiPort}/not-found` },
        );
        saveConnectorsConfig(tmpRepo, connectors);
        const partial = await runAgentPipeline({ config, runId: "20261217T130000Z" });
        assert.equal(partial.status, "completed");
        assert.equal(partial.delivery?.status, "partial");
        assert.equal(partial.delivery?.failed, 2);
        assert.equal(partial.delivery?.accepted, 1);
        assert.match(partial.delivery!.destinations[1]!.reason, /404/);
        assert.equal(webhookPayloads.length, 2);
        const report = fs.readFileSync(path.join(partial.runDir, "delivery.json"), "utf8");
        assert.doesNotMatch(report, /127\.0\.0\.1|not-found|TEST_LIFTOFF_UNSET_WEBHOOK/);
        assert.deepEqual(JSON.parse(report), partial.delivery);
        const status = await storage.getObject(STORAGE_KEYS.pipelineStatus);
        assert.deepEqual(JSON.parse(status!.data.toString("utf8")).delivery, partial.delivery);
        const watchdog = await storage.getObject(STORAGE_KEYS.watchdogStatus);
        assert.equal(JSON.parse(watchdog!.data.toString("utf8")).state, "degraded");
        const localConfig = { ...config, storage: { ...config.storage, backend: "none" as const } };
        const localRun = await runAgentPipeline({
          config: { ...localConfig, trustMode: "shadow" },
          runId: "20261217T140000Z",
        });
        const localStatus = fs.readFileSync(path.join(config.dataDir, STORAGE_KEYS.pipelineStatus), "utf8");
        assert.equal(JSON.parse(localStatus).delivery.status, "suppressed");
        assert.equal(localRun.delivery?.accepted, 0);
        assert.equal(webhookPayloads.length, 2);

        const selection = { config, runId: partial.runId, destinationId: "rejected", attempt: 1 };
        assert.deepEqual(await listUnresolvedDeliveries(config), [{ runId: partial.runId, delivery: partial.delivery }]);
        assert.deepEqual(await readDeliveryReport(localConfig, localRun.runId), localRun.delivery);
        await assert.rejects(retryNotification({ ...selection, destinationId: "ops-webhook" }), /known delivery failure/);
        await assert.rejects(retryNotification({ ...selection, runId: shadow.runId, destinationId: "ops-webhook", attempt: 0 }),
          /known delivery failure/);
        await setSharedTrustDialStage(storage, { ...dashboard, stage: "shadow" });
        await assert.rejects(retryNotification(selection), /Shadow Mode/);
        await setSharedTrustDialStage(storage, { ...dashboard, stage: "approval" });
        const retried = await retryNotification(selection);
        assert.equal(retried.destinations[1]?.attempt, 2);
        assert.equal(retried.destinations[1]?.status, "failed");
        await assert.rejects(retryNotification(selection), /No matching/);
        await resolveDelivery({ ...selection, attempt: 2, outcome: "dismiss" });
        await resolveDelivery({ ...selection, destinationId: "missing", outcome: "dismiss" });
        assert.deepEqual(await listUnresolvedDeliveries(config), []);
        assert.equal(webhookPayloads.length, 2);

        const url = `http://127.0.0.1:${apiPort}/hook`;
        const key = "TEST_LIFTOFF_RECOVERY_HOOK_" + process.pid;
        connectors.notifications = [{ type: "webhook", id: "notify", urlEnvVar: key }];
        saveConnectorsConfig(tmpRepo, connectors);
        const missingUrl = await runAgentPipeline({ config, runId: "delivery-repair" });
        assert.equal(missingUrl.delivery?.failed, 1);
        const repair = { config, runId: missingUrl.runId, destinationId: "notify", attempt: 1 };
        saveConnectorsConfig(tmpRepo, { ...connectors, notifications: [{ type: "webhook", id: "notify", url }] });
        await assert.rejects(retryNotification(repair), /destination changed/);
        saveConnectorsConfig(tmpRepo, connectors);
        process.env[key] = url;
        try {
          const attempts = await Promise.allSettled([retryNotification(repair), retryNotification(repair)]);
          assert.equal(attempts.filter((result) => result.status === "fulfilled").length, 1);
          assert.equal((await readDeliveryReport(config, repair.runId))?.accepted, 1);
          assert.equal(webhookPayloads.length, 3);

          // A directory at the receipt key forces a real write failure after the POST succeeds.
          const lostRunId = "delivery-lost-receipt";
          const receipt = path.join(config.storage.localBucketDir, STORAGE_KEYS.deliveryPrefix, lostRunId, "0000000003.json");
          fs.mkdirSync(receipt, { recursive: true });
          const lost = await runAgentPipeline({ config, runId: lostRunId });
          fs.rmdirSync(receipt);
          const lostKey = { ...repair, runId: lostRunId };
          assert.equal(lost.status, "completed");
          assert.equal(lost.delivery?.unknown, 1);
          assert.equal(webhookPayloads.length, 4);
          await assert.rejects(retryNotification(lostKey), /known delivery failure/);
          await assert.rejects(resolveDelivery({ ...lostKey, outcome: "missing" }), /sender may still be active/);
          const reader = new AgentDatabase(path.join(config.dataDir, "agent.db"), { readOnly: true });
          try {
            const run = reader.getRun(lostRunId)!;
            const replay = await deliverConfiguredNotifications({ config, run, items: reader.queryItems({ runId: lostRunId }) });
            assert.deepEqual(replay, lost.delivery);
            assert.equal(webhookPayloads.length, 4);
          } finally {
            reader.close();
          }
          const cli = spawnSync(process.execPath, [path.resolve("bin/liftoff.mjs"), "delivery", "list"], {
            cwd: tmpRepo, encoding: "utf8",
            env: { ...process.env, AGENT_REPO_DIR: tmpRepo, AGENT_SLUG: config.slug, AGENT_DATA_DIR: config.dataDir,
              STORAGE_BACKEND: "local" },
          });
          assert.equal(cli.status, 0, cli.stderr);
          assert.equal(JSON.parse(cli.stdout)[0]?.delivery?.unknown, 1);
          assert.doesNotMatch(cli.stdout, /127\.0\.0\.1|TEST_LIFTOFF|alert-42/);

          connectors.notifications = [{ type: "slack-webhook", id: "notify", webhookEnvVar: key }];
          saveConnectorsConfig(tmpRepo, connectors);
          const unconfirmed = await runAgentPipeline({ config, runId: "delivery-unconfirmed" });
          const verify = { ...repair, runId: unconfirmed.runId };
          assert.equal(unconfirmed.delivery?.unknown, 1);
          await assert.rejects(retryNotification(verify), /known delivery failure/);
          const reviewHtml = await (await fetch(`${baseUrl}/?native=1`)).text();
          assert.match(reviewHtml, /liftoff delivery list/);
          assert.match(reviewHtml, /<strong>unknown<\/strong>/);
          const studio = await startUiServer({ config, port: 0, host: "127.0.0.1", enableLocalSetupWizard: true });
          try {
            const address = `http://127.0.0.1:${studio.port}/setup`;
            const review = await (await fetch(address)).text();
            assert.match(review, /Review agent notifications/);
            assert.ok(review.includes(unconfirmed.runId));
            assert.ok(review.includes("Mark received"));
            const params = new URLSearchParams({
              run: verify.runId, destination: verify.destinationId,
              attempt: String(verify.attempt), outcome: "received", confirmed: "yes",
            });
            const crossSite = await fetch(address + "/delivery", {
              method: "POST", headers: { "Sec-Fetch-Site": "cross-site" }, body: params, redirect: "manual",
            });
            assert.equal(crossSite.status, 403);
            assert.equal((await readDeliveryReport(config, verify.runId))?.unknown, 1);
            const resolved = await fetch(address + "/delivery", { method: "POST", body: params, redirect: "manual" });
            assert.equal(resolved.status, 303);
            assert.match(resolved.headers.get("location") ?? "", /flash=/);
            assert.equal((await readDeliveryReport(config, verify.runId))?.accepted, 1);
          } finally {
            await studio.close();
          }
          const statusResponse = await fetch(`${baseUrl}/api/status`);
          assert.equal(statusResponse.status, 200);
          const reconciled = z.object({
            pipelineStatus: z.object({
              delivery: z.object({ accepted: z.int().nonnegative(), unknown: z.int().nonnegative() }),
              stage: z.string(),
            }),
          }).parse(await statusResponse.json());
          assert.equal(reconciled.pipelineStatus.delivery.accepted, 1);
          assert.equal(reconciled.pipelineStatus.delivery.unknown, 0);
          assert.doesNotMatch(reconciled.pipelineStatus.stage, /unconfirmed/);
          await assert.rejects(resolveDelivery({ ...verify, outcome: "missing" }));
          assert.equal(webhookPayloads.length, 5);
          const absent = await runAgentPipeline({ config, runId: "delivery-verify-missing" });
          const absentKey = { ...verify, runId: absent.runId };
          assert.equal((await resolveDelivery({ ...absentKey, outcome: "missing" })).failed, 1);
          assert.equal(webhookPayloads.length, 6);
          process.env[key] = url + "/changed";
          await assert.rejects(retryNotification(absentKey), /destination changed/);
          process.env[key] = url;
          await assert.rejects(retryNotification({ ...absentKey, config: { ...config, paused: true } }), /paused/);
          await assert.rejects(retryNotification({ ...absentKey, config: { ...config, name: "Changed" } }),
            /original notification data/);
          const retriedMissing = await retryNotification(absentKey);
          assert.equal(retriedMissing.destinations[0]?.attempt, 2);
          assert.equal(retriedMissing.unknown, 1);
          assert.equal(webhookPayloads.length, 7);
          await assert.rejects(resolveDelivery({ ...absentKey, outcome: "received" }), /No matching/);
          const history = await storage.listObjects(STORAGE_KEYS.deliveryPrefix + "/");
          for (const file of history) {
            const saved = await storage.getObject(file);
            assert.doesNotMatch(saved!.data.toString(), /127\.0\.0\.1|TEST_LIFTOFF|alert-42|sk-ant-api/);
          }
        } finally {
          delete process.env[key];
        }
      } finally {
        await ui.close();
      }
    } finally {
      await new Promise<void>((resolve) => mockExternalApi.close(() => resolve()));
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});
