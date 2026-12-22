import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { z } from "zod";
import { runAgentPipeline } from "../src/agent/pipeline.ts";
import {
  MockSubscriptionCliExecutor,
  type StructuredExecutionRequest,
  type SubscriptionCliExecutor,
} from "../src/cli-runner/executor.ts";
import { loadConfig } from "../src/config.ts";
import { controlEvidence } from "../src/security/control-evidence.ts";
import { startUiServer } from "../src/server/serve.ts";

describe("Autonomous pipeline, targeted retry, caching, and portable UI server", () => {
  it("evaluates items, caches SHA-256 steps on second run, and serves IAP + CSV + annotations", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-starter-e2e-"));
    try {
      const repoRoot = process.cwd();
      const config = loadConfig({
        AGENT_SLUG: "test-agent",
        AGENT_NAME: "Test Autonomous Agent",
        AGENT_CLI: "mock",
        AGENT_MODE: "hybrid",
        AGENT_REPO_DIR: repoRoot,
        AGENT_SIGNALS_FILE: "agent/sample-signals.json",
        AGENT_DATA_DIR: tmpDir,
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "iap",
        UI_ADMIN_EMAILS: "carlos@example.com",
      });

      // 1. First run: evaluates all 3 sample signals and publishes to local bucket
      const firstRun = await runAgentPipeline({
        config,
        runId: "20261217T070700Z",
      });
      assert.equal(firstRun.status, "completed");
      assert.equal(firstRun.itemsTotal, 3);
      assert.equal(firstRun.cacheHits, 0);
      assert.equal(firstRun.evaluatedCount, 3);

      // 2. Second run with unchanged rubric & signals: 100% SHA-256 step_cache hits
      const secondRun = await runAgentPipeline({
        config,
        runId: "20261217T080700Z",
      });
      assert.equal(secondRun.status, "completed");
      assert.equal(secondRun.cacheHits, 3);
      assert.equal(secondRun.evaluatedCount, 0);
      assert.ok(controlEvidence(config.dataDir).observations.every(row => row.status === "unobserved"));

      // 3. Start UI server in strict IAP mode and verify auth, JSON API, CSV export, and annotations
      const ui = await startUiServer({ config, port: 0, host: "127.0.0.1" });
      const baseUrl = `http://127.0.0.1:${ui.port}`;
      try {
        // Health check requires no auth
        const healthResp = await fetch(`${baseUrl}/healthz`);
        assert.equal(healthResp.status, 200);

        // Unauthenticated request rejected in IAP mode
        const unauthResp = await fetch(`${baseUrl}/api/status`);
        assert.equal(unauthResp.status, 401);

        // Authenticated IAP request succeeds
        const iapHeaders = {
          "X-Goog-Authenticated-User-Email": "accounts.google.com:Carlos@Example.com",
        };
        const statusResp = await fetch(`${baseUrl}/api/status`, { headers: iapHeaders });
        assert.equal(statusResp.status, 200);
        const statusBody = z.object({
          viewer: z.object({ email: z.string(), isAdmin: z.boolean() }),
          latestRun: z.object({ runId: z.string() }),
        }).parse(await statusResp.json());
        assert.equal(statusBody.viewer.email, "carlos@example.com");
        assert.equal(statusBody.viewer.isAdmin, true);
        const observed = controlEvidence(config.dataDir);
        const values = new Map(observed.observations.map(row => [row.control, row.value]));
        assert.equal(values.get("dashboardListener"), "loopback");
        assert.equal(values.get("dashboardAuthMode"), "iap");
        assert.equal(values.get("dashboardAdminList"), "configured");
        assert.equal(values.get("dashboardSignIn"), "iap");
        assert.equal(values.get("dashboardRole"), "admin");
        assert.ok(!JSON.stringify(observed).includes(statusBody.viewer.email));
        assert.equal(statusBody.latestRun.runId, "20261217T080700Z");

        // CSV export
        const csvResp = await fetch(`${baseUrl}/items?format=csv`, { headers: iapHeaders });
        assert.equal(csvResp.status, 200);
        const csvText = await csvResp.text();
        assert.ok(csvText.includes("sig-101"));

        // Submit an operator override annotation and trigger request
        const annResp = await fetch(`${baseUrl}/annotations`, {
          method: "POST",
          headers: { ...iapHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({
            target_kind: "item",
            target_id: "sig-103",
            form_kind: "item_override",
            priority: "high",
            action_required: "true",
            owner: "ops-lead",
            note: "Bumping priority for maintenance window",
          }),
        });
        assert.equal(annResp.status, 201);

        const trigResp = await fetch(`${baseUrl}/trigger`, {
          method: "POST",
          headers: { ...iapHeaders, Accept: "application/json" },
        });
        assert.equal(trigResp.status, 202);
      } finally {
        await ui.close();
      }

      // 4. Third run picks up the UI annotation override automatically
      const thirdRun = await runAgentPipeline({
        config,
        runId: "20261217T090700Z",
      });
      assert.equal(thirdRun.status, "completed");
      const dataJson = JSON.parse(
        fs.readFileSync(path.join(thirdRun.runDir, "data.json"), "utf8"),
      ) as { items: Array<{ itemId: string; priority: string; owner: string }> };
      const sig103 = dataJson.items.find((i) => i.itemId === "sig-103");
      assert.equal(sig103?.priority, "high");
      assert.equal(sig103?.owner, "ops-lead");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("performs one targeted retry when an evaluation cites a non-existent evidence ID", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-starter-retry-"));
    try {
      const repoRoot = process.cwd();
      const config = loadConfig({
        AGENT_SLUG: "retry-agent",
        AGENT_CLI: "mock",
        AGENT_MODE: "pipeline",
        AGENT_REPO_DIR: repoRoot,
        AGENT_SIGNALS_FILE: "agent/sample-signals.json",
        AGENT_DATA_DIR: tmpDir,
        STORAGE_BACKEND: "none",
      });

      const fallback = new MockSubscriptionCliExecutor();
      let calls = 0;
      const flakyExecutor: SubscriptionCliExecutor = {
        checkAuthStatus: (cli) => fallback.checkAuthStatus(cli),
        executeWorkspaceAgent: (req) => fallback.executeWorkspaceAgent(req),
        async executeStructured(req: StructuredExecutionRequest): Promise<unknown> {
          calls += 1;
          const good = (await fallback.executeStructured(req)) as {
            evaluations: Array<Record<string, unknown>>;
          };
          if (calls === 1 && good.evaluations[0]) {
            // Corrupt citation on first attempt to verify semantic validation + targeted retry
            good.evaluations[0] = {
              ...good.evaluations[0],
              citations: ["ev-nonexistent-999"],
            };
          }
          return good;
        },
      };

      const res = await runAgentPipeline({
        config,
        executor: flakyExecutor,
        runId: "20261217T100000Z",
      });
      assert.equal(res.status, "completed");
      assert.equal(res.retriedCount, 1);
      assert.equal(calls, 2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
