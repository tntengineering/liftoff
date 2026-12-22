import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadContinuationCheckpoint } from "../src/agent/continuation.ts";
import { runAgentPipeline } from "../src/agent/pipeline.ts";
import {
  formatAccountTarget,
  rotateToNextFallbackAccount,
  saveFailoverChainSettings,
} from "../src/cli-runner/accounts.ts";
import {
  type AuthCheckResult,
  CliExecutionError,
  MockSubscriptionCliExecutor,
  type StructuredExecutionRequest,
  type SubscriptionCliExecutor,
  type WorkspaceExecutionRequest,
  type WorkspaceExecutionResult,
} from "../src/cli-runner/executor.ts";
import { type CliProvider, loadConfig } from "../src/config.ts";
import { startUiServer } from "../src/server/serve.ts";
import { createStorageAdapter } from "../src/storage/index.ts";

describe("Multi-account bounce-back chains (3-4+ accounts), usage alerts, and Pause & Advise policy", () => {
  it("cascades automatically across 4 accounts (codex:seat1 -> codex:seat2 -> codex:seat3 -> claude) and dispatches usage failover alert", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-4hop-cascade-"));
    const alertPayloads: Array<Record<string, unknown>> = [];

    const hookServer = http.createServer((req, res) => {
      if (req.method === "POST" && req.url === "/alerts") {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          alertPayloads.push(
            JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
          );
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => hookServer.listen(0, "127.0.0.1", resolve));
    const port = (hookServer.address() as AddressInfo).port;
    const alertUrl = `http://127.0.0.1:${port}/alerts`;

    const mockDelegate = new MockSubscriptionCliExecutor();
    let finalClaudeWorkspacePrompt = "";

    const fourHopExecutor: SubscriptionCliExecutor = {
      async checkAuthStatus(cli: CliProvider, accountProfile?: string): Promise<AuthCheckResult> {
        return {
          cli,
          accountProfile,
          authenticated: true,
          detail: `${cli}:${accountProfile ?? "default"} ready`,
          loginHint: "",
        };
      },
      async executeStructured(req: StructuredExecutionRequest): Promise<unknown> {
        return mockDelegate.executeStructured(req);
      },
      async executeWorkspaceAgent(req: WorkspaceExecutionRequest): Promise<WorkspaceExecutionResult> {
        const target = formatAccountTarget({ cli: req.cli, accountProfile: req.accountProfile });
        if (target === "codex:seat1") {
          fs.writeFileSync(
            path.join(req.workspaceDir, "step1-notes.md"),
            "# Step 1 completed on seat1\n",
            "utf8",
          );
          throw new CliExecutionError({
            message: "HTTP 429: codex:seat1 usage limit reached.",
            cli: "codex",
            accountProfile: "seat1",
            exitCode: 1,
            partialStdout: "Seat 1 finished step1-notes.md; remaining synthesis pending.",
          });
        }
        if (target === "codex:seat2") {
          throw new CliExecutionError({
            message: "HTTP 429: codex:seat2 out of credits.",
            cli: "codex",
            accountProfile: "seat2",
            exitCode: 1,
            partialStdout: "",
          });
        }
        if (target === "codex:seat3") {
          throw new CliExecutionError({
            message: "HTTP 429: codex:seat3 weekly quota exhausted.",
            cli: "codex",
            accountProfile: "seat3",
            exitCode: 1,
            partialStdout: "",
          });
        }
        finalClaudeWorkspacePrompt = req.prompt;
        return {
          summaryText: "Completed synthesis on 4th account (claude) after 3 Codex seats ran out.",
          durationMs: 15,
        };
      },
    };

    try {
      fs.mkdirSync(path.join(tmpRepo, "agent", "workspace"), { recursive: true });
      fs.writeFileSync(path.join(tmpRepo, "agent", "RUBRIC.md"), "# Ops Rubric\n", "utf8");
      fs.copyFileSync(
        path.join(process.cwd(), "agent", "sample-signals.json"),
        path.join(tmpRepo, "agent", "sample-signals.json"),
      );

      const config = loadConfig({
        AGENT_SLUG: "four-hop-worker",
        AGENT_NAME: "Four-Hop Worker",
        AGENT_CLI: "codex:seat1",
        AGENT_FALLBACK_CLIS: "codex:seat2,codex:seat3,claude",
        AGENT_QUOTA_POLICY: "automatic",
        AGENT_MODE: "hybrid",
        AGENT_REPO_DIR: tmpRepo,
        AGENT_SIGNALS_FILE: "agent/sample-signals.json",
        AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
        STORAGE_BACKEND: "local",
        UI_ENABLED: "false",
        WATCHDOG_ALERT_WEBHOOK_URL: alertUrl,
      });

      const res = await runAgentPipeline({
        config,
        executor: fourHopExecutor,
        runId: "20261218T110000Z",
      });

      assert.equal(res.status, "completed");
      assert.equal(res.effectiveCli, "claude");
      assert.equal(res.failoverCount, 3);
      assert.ok(finalClaudeWorkspacePrompt.includes("Seat 1 finished step1-notes.md"));
      assert.ok(finalClaudeWorkspacePrompt.includes("step1-notes.md"));

      // Verify alert webhook reported the full 4-account cascade path!
      assert.equal(alertPayloads.length, 1);
      const alertText = String(alertPayloads[0]?.text ?? "");
      assert.ok(
        alertText.includes("codex:seat1 -> codex:seat2 -> codex:seat3 -> claude"),
        `Expected full cascade path in alert text, got: ${alertText}`,
      );
    } finally {
      await new Promise<void>((resolve) => hookServer.close(() => resolve()));
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it("supports AGENT_QUOTA_POLICY=pause (Pause & Advise alert + /agents banner) and rotates ring via rotateToNextFallbackAccount", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-pause-advise-"));
    const alertPayloads: Array<Record<string, unknown>> = [];

    const hookServer = http.createServer((req, res) => {
      if (req.method === "POST" && req.url === "/alerts") {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          alertPayloads.push(
            JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
          );
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => hookServer.listen(0, "127.0.0.1", resolve));
    const port = (hookServer.address() as AddressInfo).port;
    const alertUrl = `http://127.0.0.1:${port}/alerts`;

    const mockDelegate = new MockSubscriptionCliExecutor();
    const invokedWorkspaceAccounts: string[] = [];
    let seat2ReceivedPrompt = "";

    const pausePolicyExecutor: SubscriptionCliExecutor = {
      async checkAuthStatus(cli: CliProvider, accountProfile?: string): Promise<AuthCheckResult> {
        return { cli, accountProfile, authenticated: true, detail: "ok", loginHint: "" };
      },
      async executeStructured(req: StructuredExecutionRequest): Promise<unknown> {
        return mockDelegate.executeStructured(req);
      },
      async executeWorkspaceAgent(req: WorkspaceExecutionRequest): Promise<WorkspaceExecutionResult> {
        const label = formatAccountTarget({ cli: req.cli, accountProfile: req.accountProfile });
        invokedWorkspaceAccounts.push(label);
        if (label === "codex:seat1") {
          fs.writeFileSync(
            path.join(req.workspaceDir, "draft-analysis.md"),
            "# Partial Analysis from Seat 1\n",
            "utf8",
          );
          throw new CliExecutionError({
            message: "You have reached your usage limit on codex:seat1.",
            cli: "codex",
            accountProfile: "seat1",
            exitCode: 1,
            partialStdout: "Drafted sections A and B in draft-analysis.md; section C remaining.",
          });
        }
        seat2ReceivedPrompt = req.prompt;
        return {
          summaryText: "Seat 2 picked up from paused checkpoint and finished section C.",
          durationMs: 11,
        };
      },
    };

    try {
      fs.mkdirSync(path.join(tmpRepo, "agent", "workspace"), { recursive: true });
      fs.writeFileSync(path.join(tmpRepo, "agent", "RUBRIC.md"), "# Rubric\n", "utf8");
      fs.writeFileSync(
        path.join(tmpRepo, "agent", "sample-signals.json"),
        JSON.stringify([
          {
            id: "sig-pause-1",
            title: "Enterprise Expansion Signal",
            source: "crm",
            status: "open",
            updatedAt: "2026-12-18T09:30:00Z",
            evidence: [{ id: "ev-1", timestamp: "2026-12-18T09:30:00Z", author: "crm", text: "High priority" }],
          },
        ]),
        "utf8",
      );

      // Persist primary account + 3-backup chain with quotaPolicy="pause"
      fs.writeFileSync(
        path.join(tmpRepo, "agent.config.env"),
        'AGENT_SLUG="advised-worker"\nAGENT_NAME="Advised Worker"\nAGENT_CLI="codex"\nAGENT_ACCOUNT_PROFILE="seat1"\n',
        "utf8",
      );
      const savedChain = saveFailoverChainSettings(tmpRepo, {
        fallbackChainRaw: "codex:seat2,codex:seat3,claude",
        quotaPolicy: "pause",
      });
      assert.equal(savedChain.quotaPolicy, "pause");
      assert.equal(savedChain.validatedTargets.length, 3);

      const cfg1 = loadConfig({
        AGENT_SLUG: "advised-worker",
        AGENT_NAME: "Advised Worker",
        AGENT_CLI: "codex",
        AGENT_ACCOUNT_PROFILE: "seat1",
        AGENT_FALLBACK_CLIS: "codex:seat2,codex:seat3,claude",
        AGENT_QUOTA_POLICY: "pause",
        AGENT_MODE: "hybrid",
        AGENT_REPO_DIR: tmpRepo,
        AGENT_SIGNALS_FILE: "agent/sample-signals.json",
        AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "auto",
        UI_LOCAL_DEV_EMAIL: "admin@company.com",
        UI_ADMIN_EMAILS: "admin@company.com",
        WATCHDOG_ALERT_WEBHOOK_URL: alertUrl,
      });

      // 1. Run 1 hits usage cap on codex:seat1 -> pauses & advises instead of auto-switching!
      const run1 = await runAgentPipeline({
        config: cfg1,
        executor: pausePolicyExecutor,
        runId: "20261218T111500Z",
      });

      assert.equal(run1.status, "paused");
      assert.deepEqual(invokedWorkspaceAccounts, ["codex:seat1"]);
      assert.match(fs.readFileSync(path.join(tmpRepo, "agent.config.env"), "utf8"), /AGENT_PAUSED="true"/);

      // Verify Pause & Advise alert fired naming codex:seat1 and next backup codex:seat2!
      assert.equal(alertPayloads.length, 1);
      const advisoryText = String(alertPayloads[0]?.text ?? "");
      const issues = (alertPayloads[0]?.issues ?? []) as Array<{ kind: string }>;
      assert.ok(advisoryText.includes("codex:seat1"));
      assert.ok(advisoryText.includes("codex:seat2"));
      assert.equal(issues[0]?.kind, "quota_paused_advisory");

      // Verify /agents dashboard renders the Usage Limit Reached banner & 1-click Switch button!
      const ui = await startUiServer({ config: cfg1, host: "127.0.0.1", port: 0 });
      try {
        const agentsHtmlRes = await fetch(`http://127.0.0.1:${ui.port}/agents`);
        assert.equal(agentsHtmlRes.status, 200);
        const html = await agentsHtmlRes.text();
        assert.ok(html.includes("Usage Limit Reached on"));
        assert.ok(html.includes("codex:seat1"));
        assert.ok(html.includes("Switch to Next Account (codex:seat2)"));
      } finally {
        await ui.close();
      }

      // 2. Operator approves switching to next account (`liftoff switch-account --next --resume` / `rotateToNextFallbackAccount`)
      const rotated = rotateToNextFallbackAccount(tmpRepo);
      assert.equal(rotated.previousActive, "codex:seat1");
      assert.equal(formatAccountTarget(rotated.newActive), "codex:seat2");
      // Exhausted codex:seat1 rotated to the tail of the chain for when its 5-hour window resets!
      assert.deepEqual(rotated.remainingChain, ["codex:seat3", "claude", "codex:seat1"]);

      const cfg2 = loadConfig({
        AGENT_SLUG: "advised-worker",
        AGENT_NAME: "Advised Worker",
        AGENT_CLI: rotated.newActive.cli,
        AGENT_ACCOUNT_PROFILE: rotated.newActive.accountProfile ?? "",
        AGENT_FALLBACK_CLIS: rotated.remainingChain.join(","),
        AGENT_QUOTA_POLICY: "pause",
        AGENT_PAUSED: "false",
        AGENT_MODE: "hybrid",
        AGENT_REPO_DIR: tmpRepo,
        AGENT_SIGNALS_FILE: "agent/sample-signals.json",
        AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
        STORAGE_BACKEND: "local",
        UI_ENABLED: "false",
      });

      const run2 = await runAgentPipeline({
        config: cfg2,
        executor: pausePolicyExecutor,
        runId: "20261218T112000Z",
      });

      assert.equal(run2.status, "completed");
      assert.equal(run2.resumedFromCheckpoint, true);
      assert.equal(run2.cacheHits, 1);
      assert.equal(run2.evaluatedCount, 0);
      assert.ok(seat2ReceivedPrompt.includes("Drafted sections A and B in draft-analysis.md"));
      assert.ok(seat2ReceivedPrompt.includes("draft-analysis.md"));

      const storage = createStorageAdapter(cfg2);
      assert.equal(await loadContinuationCheckpoint({ storage }), null);
    } finally {
      await new Promise<void>((resolve) => hookServer.close(() => resolve()));
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it("documents multi-account bounce-back, usage alerts, and plain-English Claude/Codex controls in README & skills", () => {
    const readme = fs.readFileSync(path.join(process.cwd(), "README.md"), "utf8");
    assert.ok(readme.includes('href="#multi-account-failover"'));
    assert.ok(readme.includes('<a id="multi-account-failover"></a>'));
    assert.ok(readme.includes("liftoff_manage_accounts"));
    assert.ok(readme.includes("liftoff accounts chain"));
    assert.ok(readme.includes("liftoff switch-account --next --resume"));

    const switchSkill = fs.readFileSync(
      path.join(process.cwd(), "plugins", "cloud-agent", "skills", "switch-account", "SKILL.md"),
      "utf8",
    );
    assert.ok(switchSkill.includes("switch-account --next --resume"));
    assert.ok(switchSkill.includes("accounts chain"));

    const manageSkill = fs.readFileSync(
      path.join(process.cwd(), ".agents", "skills", "cloud-manage", "SKILL.md"),
      "utf8",
    );
    assert.ok(manageSkill.includes("liftoff_manage_accounts"));
    assert.ok(manageSkill.includes("accounts chain"));

    // Verify README embeds publicly reachable GitHub Pages SVG previews (so npmjs.com never 404s even when GitHub repo is private)
    assert.ok(!readme.includes('src="docs/assets/'), "README must not use relative docs/assets/ img src that 404s on npmjs.com");
    assert.ok(!readme.includes('srcset="docs/assets/'), "README must not use relative docs/assets/ srcset that 404s on npmjs.com");
    assert.ok(readme.includes('src="https://tntengineering.github.io/liftoff/assets/setup-wizard-preview.svg"'));
    assert.ok(readme.includes('src="https://tntengineering.github.io/liftoff/assets/fleet-and-failover-preview.svg"'));
    assert.ok(fs.existsSync(path.join(process.cwd(), "website", "public", "assets", "setup-wizard-preview.svg")));
    assert.ok(
      fs.existsSync(path.join(process.cwd(), "website", "public", "assets", "fleet-and-failover-preview.svg")),
    );
  });
});
