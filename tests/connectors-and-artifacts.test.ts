import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { enableMcpPreset, saveConnectorsConfig } from "../src/agent/connectors.ts";
import { runAgentPipeline } from "../src/agent/pipeline.ts";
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
      const mcpJson = JSON.parse(fs.readFileSync(mcpRes.mcpJsonPath, "utf8")) as {
        mcpServers: Record<string, { args: string[] }>;
      };
      assert.ok(mcpJson.mcpServers.hubspot?.args.includes("@hubspot/mcp-server"));

      // 2. Configure zero-code inbound http-json source + outbound webhook sink
      saveConnectorsConfig(tmpRepo, {
        useSampleSignalsWhenEmpty: false,
        mcpServers: ["hubspot"],
        sources: [
          {
            id: "crm-feed",
            type: "http-json",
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

      const runRes = await runAgentPipeline({
        config,
        runId: "20261217T120000Z",
      });
      assert.equal(runRes.status, "completed");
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
        const dataJson = (await dataResp.json()) as {
          agentName: string;
          run: { runId: string };
          items: Array<{ itemId: string }>;
        };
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
      } finally {
        await ui.close();
      }
    } finally {
      await new Promise<void>((resolve) => mockExternalApi.close(() => resolve()));
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});
