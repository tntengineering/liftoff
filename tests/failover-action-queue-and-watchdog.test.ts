import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { z } from "zod";
import { assertSafeActionTargetUrl } from "../src/agent/action-queue.ts";
import { runAgentPipeline } from "../src/agent/pipeline.ts";
import { runWatchdogHealthCheck } from "../src/agent/watchdog.ts";
import {
  type AuthCheckResult,
  MockSubscriptionCliExecutor,
  type StructuredExecutionRequest,
  type SubscriptionCliExecutor,
  type WorkspaceExecutionRequest,
  type WorkspaceExecutionResult,
} from "../src/cli-runner/executor.ts";
import { type CliProvider, loadConfig } from "../src/config.ts";
import { startUiServer } from "../src/server/serve.ts";
import { AgentDatabase } from "../src/storage/db.ts";
import { createStorageAdapter } from "../src/storage/index.ts";

describe("Automatic Subscription Quota Failover, Optional Action Queue, and Silent-Failure Watchdog", () => {
  it("fails over automatically on 429 subscription cap, stages actions without auto-executing, and executes upon human approval", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-failover-actions-"));
    let heartbeatPings = 0;
    const executedActionPayloads: Array<Record<string, unknown>> = [];
    const watchdogAlerts: Array<Record<string, unknown>> = [];

    const mockHookServer = http.createServer((req, res) => {
      if (req.method === "GET" && req.url === "/heartbeat") {
        heartbeatPings += 1;
        res.writeHead(200);
        res.end("ok");
        return;
      }
      if (req.method === "POST" && req.url === "/execute-action") {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          executedActionPayloads.push(
            JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
          );
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }
      if (req.method === "POST" && req.url === "/watchdog-alert") {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          watchdogAlerts.push(
            JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
          );
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ alerted: true }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mockHookServer.listen(0, "127.0.0.1", resolve));
    const port = (mockHookServer.address() as AddressInfo).port;
    const hookBase = `http://127.0.0.1:${port}`;

    // Custom executor:
    // - "claude": authenticated, but hits a 5-hour subscription rate-limit (429) during execution
    // - "codex": unauthenticated (skipped automatically!)
    // - "gemini": authenticated and succeeds via deterministic mock
    const mockDelegate = new MockSubscriptionCliExecutor();
    const quotaSimExecutor: SubscriptionCliExecutor = {
      async checkAuthStatus(cli: CliProvider): Promise<AuthCheckResult> {
        if (cli === "codex") {
          return {
            cli,
            authenticated: false,
            detail: "Codex not logged in on this VM",
            loginHint: "codex login",
          };
        }
        return { cli, authenticated: true, detail: `${cli} ready`, loginHint: "" };
      },
      async executeStructured(req: StructuredExecutionRequest): Promise<unknown> {
        if (req.cli === "claude") {
          throw new Error("HTTP 429: Claude 5-hour subscription usage limit reached; try again later.");
        }
        return mockDelegate.executeStructured(req);
      },
      async executeWorkspaceAgent(req: WorkspaceExecutionRequest): Promise<WorkspaceExecutionResult> {
        if (req.cli === "claude") {
          throw new Error("HTTP 429: Claude subscription quota reached.");
        }
        return mockDelegate.executeWorkspaceAgent(req);
      },
    };

    try {
      fs.mkdirSync(path.join(tmpRepo, "agent", "workspace"), { recursive: true });
      fs.writeFileSync(path.join(tmpRepo, "agent", "RUBRIC.md"), "# Ops Rubric\n", "utf8");
      fs.writeFileSync(
        path.join(tmpRepo, "agent", "sample-signals.json"),
        JSON.stringify([
          {
            id: "inc-901",
            title: "Urgent Checkout Payment Webhook Timeout",
            source: "webhook",
            status: "open",
            updatedAt: "2026-12-17T23:00:00Z",
            evidence: [
              {
                id: "ev-901",
                timestamp: "2026-12-17T23:00:00Z",
                author: "pager",
                text: "Urgent payment gateway timeout affecting checkout.",
              },
            ],
          },
        ]),
        "utf8",
      );

      const config = loadConfig({
        AGENT_SLUG: "resilient-ops",
        AGENT_NAME: "Resilient Ops Agent",
        AGENT_CLI: "claude",
        AGENT_FALLBACK_CLIS: "codex,gemini",
        AGENT_MODE: "hybrid",
        ACTION_QUEUE_ENABLED: "true",
        HEARTBEAT_PING_URL: `${hookBase}/heartbeat`,
        WATCHDOG_ALERT_WEBHOOK_URL: `${hookBase}/watchdog-alert`,
        AGENT_REPO_DIR: tmpRepo,
        AGENT_SIGNALS_FILE: "agent/sample-signals.json",
        AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "auto",
        UI_LOCAL_DEV_EMAIL: "admin@localhost",
        UI_ADMIN_EMAILS: "admin@localhost",
      });

      const shadow = await runAgentPipeline({
        config: { ...config, trustMode: "shadow" },
        executor: quotaSimExecutor,
        runId: "20261217T230000Z",
      });
      assert.equal(shadow.stagedActionsCount, 0);
      assert.equal(heartbeatPings, 0);
      assert.equal(watchdogAlerts.length, 0);
      const runRes = await runAgentPipeline({
        config,
        executor: quotaSimExecutor,
        runId: "20261217T231500Z",
      });

      assert.equal(runRes.status, "completed");
      assert.equal(runRes.effectiveCli, "gemini");
      assert.ok((runRes.failoverCount ?? 0) >= 1);
      assert.equal(runRes.stagedActionsCount, 1);
      assert.equal(heartbeatPings, 1);
      assert.equal(watchdogAlerts.length, 1); // Degraded warning noting primary failed over to backup

      // Critical invariant: unattended run NEVER auto-executed the staged action!
      assert.equal(executedActionPayloads.length, 0);

      // SSRF guard blocks cloud metadata endpoints
      assert.throws(() => assertSafeActionTargetUrl("http://169.254.169.254/latest/meta-data/"));

      // Human reviews & clicks "Approve & Execute" via UI / JSON API
      const ui = await startUiServer({ config, port: 0, host: "127.0.0.1" });
      const uiBase = `http://127.0.0.1:${ui.port}`;
      try {
        const listResp = await fetch(`${uiBase}/api/actions`);
        assert.equal(listResp.status, 200);
        const listJson = z.object({
          enabled: z.boolean(),
          actions: z.array(z.object({ id: z.string(), status: z.string() })),
        }).parse(await listResp.json());
        assert.equal(listJson.enabled, true);
        assert.equal(listJson.actions.length, 1);
        assert.equal(listJson.actions[0]?.status, "pending");
        const actId = listJson.actions[0]!.id;

        const switchTrust = async (stage: "shadow" | "approval") => {
          const change = await fetch(`${uiBase}/team/trust-dial`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "set_stage", stage }),
            redirect: "manual",
          });
          assert.ok(change.status === 302 || change.status === 303);
          const state = await fetch(`${uiBase}/api/trust-dial`);
          const trust = z.object({ stage: z.string() }).parse(await state.json());
          assert.equal(trust.stage, stage);
        };
        await switchTrust("shadow");
        const blocked = await fetch(`${uiBase}/actions/decide`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action_id: actId, decision: "approve", target: `${hookBase}/execute-action` }),
        });
        assert.equal(blocked.status, 400);
        assert.match(await blocked.text(), /Shadow Mode/);
        assert.equal(executedActionPayloads.length, 0);
        await switchTrust("approval");
        const approveResp = await fetch(`${uiBase}/actions/decide`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            action_id: actId,
            decision: "approve",
            target: `${hookBase}/execute-action`,
            payload: { itemId: "inc-901", approvedNote: "Escalated to payment on-call" },
          }),
        });
        assert.equal(approveResp.status, 200);
        const approvedAction = z.object({ status: z.string() }).parse(await approveResp.json());
        assert.equal(approvedAction.status, "executed");
        assert.equal(executedActionPayloads.length, 1);
        assert.equal(executedActionPayloads[0]?.approvedNote, "Escalated to payment on-call");
      } finally {
        await ui.close();
      }
    } finally {
      await new Promise<void>((resolve) => mockHookServer.close(() => resolve()));
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it("alerts on expired subscription OAuth and missed schedule windows with cooldown deduplication", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-watchdog-test-"));
    const alertsReceived: Array<Record<string, unknown>> = [];

    const alertServer = http.createServer((req, res) => {
      if (req.method === "POST" && req.url === "/wd") {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          alertsReceived.push(
            JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
          );
          res.writeHead(200);
          res.end("ok");
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => alertServer.listen(0, "127.0.0.1", resolve));
    const port = (alertServer.address() as AddressInfo).port;

    try {
      fs.mkdirSync(path.join(tmpRepo, "agent", "workspace"), { recursive: true });
      const config = loadConfig({
        AGENT_SLUG: "nightly-watch",
        AGENT_NAME: "Nightly Watch",
        AGENT_CLI: "claude",
        WATCHDOG_ENABLED: "true",
        WATCHDOG_MAX_STALE_HOURS: "24",
        WATCHDOG_COOLDOWN_MINUTES: "120",
        WATCHDOG_ALERT_WEBHOOK_URL: `http://127.0.0.1:${port}/wd`,
        AGENT_REPO_DIR: tmpRepo,
        AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
        STORAGE_BACKEND: "local",
        UI_ENABLED: "false",
      });
      const storage = createStorageAdapter(config);

      // Seed a run that finished 30 hours ago (> 24h threshold)
      fs.mkdirSync(config.dataDir, { recursive: true });
      const db = new AgentDatabase(path.join(config.dataDir, "agent.db"));
      db.recordRun(
        {
          runId: "20261216T120000Z",
          startedAt: "2026-12-16T11:59:00.000Z",
          finishedAt: "2026-12-16T12:00:00.000Z",
          status: "completed",
          cli: "claude",
          mode: "pipeline",
          itemsTotal: 2,
          itemsActionRequired: 0,
          summaryMarkdown: "OK",
          metrics: {},
          data: {},
        },
        [],
      );
      db.close();

      const expiredExecutor: SubscriptionCliExecutor = {
        async checkAuthStatus(cli: CliProvider): Promise<AuthCheckResult> {
          return {
            cli,
            authenticated: false,
            detail: "OAuth refresh token expired",
            loginHint: "./deploy/connect-subscription.sh --switch --cli claude",
          };
        },
        async executeStructured() {
          throw new Error("not used");
        },
        async executeWorkspaceAgent() {
          throw new Error("not used");
        },
      };

      const checkTime1 = new Date("2026-12-17T18:00:00.000Z"); // 30h after last run
      const rep1 = await runWatchdogHealthCheck({
        config,
        storage,
        executor: expiredExecutor,
        now: checkTime1,
      });

      assert.equal(rep1.state, "critical");
      assert.equal(rep1.hoursSinceLastRun, 30);
      assert.ok(rep1.issues.some((i) => i.kind === "subscription_auth_expired"));
      assert.ok(rep1.issues.some((i) => i.kind === "stale_heartbeat"));
      assert.equal(alertsReceived.length, 1);

      // Second check 10 minutes later (< 120m cooldown) MUST NOT spam duplicate alerts
      const checkTime2 = new Date("2026-12-17T18:10:00.000Z");
      const rep2 = await runWatchdogHealthCheck({
        config,
        storage,
        executor: expiredExecutor,
        now: checkTime2,
      });
      assert.equal(rep2.state, "critical");
      assert.equal(alertsReceived.length, 1);
    } finally {
      await new Promise<void>((resolve) => alertServer.close(() => resolve()));
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});
