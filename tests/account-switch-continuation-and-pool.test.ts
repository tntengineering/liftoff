import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadContinuationCheckpoint } from "../src/agent/continuation.ts";
import { runAgentPipeline } from "../src/agent/pipeline.ts";
import { switchConfiguredAgentAccount } from "../src/cli-runner/accounts.ts";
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
import { createStorageAdapter } from "../src/storage/index.ts";

describe("Mid-task continuation across same-model account switches (codex:seat1 -> codex:seat2) & cross-model switches (codex -> claude)", () => {
  it("continues mid-task on a second account of the SAME model (codex:seat1 -> codex:seat2) while retaining partial work & model", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-same-model-pool-"));
    const observedWorkspaceCalls: Array<{
      cli: string;
      accountProfile?: string;
      model?: string;
      prompt: string;
    }> = [];

    const mockDelegate = new MockSubscriptionCliExecutor();
    const dualCodexExecutor: SubscriptionCliExecutor = {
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
        observedWorkspaceCalls.push({
          cli: req.cli,
          accountProfile: req.accountProfile,
          model: req.model,
          prompt: req.prompt,
        });

        // Seat 1 writes partial files to workspace, prints 70% progress, then runs out of usage!
        if (req.cli === "codex" && req.accountProfile === "seat1") {
          fs.writeFileSync(
            path.join(req.workspaceDir, "phase1-findings.md"),
            "# Phase 1 Completed by Seat 1\n- Analyzed top 3 accounts.\n",
            "utf8",
          );
          throw new CliExecutionError({
            message: "codex workspace exec failed (exit 1): You have reached your ChatGPT usage limit.",
            cli: "codex",
            accountProfile: "seat1",
            exitCode: 1,
            partialStdout: "Completed Phase 1: drafted phase1-findings.md; next step is Phase 2 synthesis.",
            stderr: "You have reached your ChatGPT usage limit.",
          });
        }

        // Seat 2 (still codex!) receives the rescued handoff and completes Phase 2
        return {
          summaryText: "Completed Phase 2 synthesis seamlessly on codex:seat2.",
          durationMs: 12,
        };
      },
    };

    try {
      fs.mkdirSync(path.join(tmpRepo, "agent", "workspace"), { recursive: true });
      fs.writeFileSync(path.join(tmpRepo, "agent", "RUBRIC.md"), "# Research Rubric\n", "utf8");
      fs.copyFileSync(
        path.join(process.cwd(), "agent", "sample-signals.json"),
        path.join(tmpRepo, "agent", "sample-signals.json"),
      );

      const config = loadConfig({
        AGENT_SLUG: "deep-worker",
        AGENT_NAME: "Deep Continuous Worker",
        AGENT_CLI: "codex:seat1",
        AGENT_MODEL: "gpt-5-codex",
        AGENT_FALLBACK_CLIS: "codex:seat2,claude",
        AGENT_MODE: "hybrid",
        AGENT_REPO_DIR: tmpRepo,
        AGENT_SIGNALS_FILE: "agent/sample-signals.json",
        AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
        STORAGE_BACKEND: "local",
        UI_ENABLED: "false",
      });

      assert.equal(config.cli, "codex");
      assert.equal(config.accountProfile, "seat1");

      const runRes = await runAgentPipeline({
        config,
        executor: dualCodexExecutor,
        runId: "20261218T100000Z",
      });

      assert.equal(runRes.status, "completed");
      assert.equal(runRes.effectiveCli, "codex:seat2");
      assert.equal(runRes.failoverCount, 1);

      // Verify Seat 2 stayed on the SAME model ("gpt-5-codex") and received Seat 1's partial progress + file list!
      assert.equal(observedWorkspaceCalls.length, 2);
      assert.equal(observedWorkspaceCalls[1]?.cli, "codex");
      assert.equal(observedWorkspaceCalls[1]?.accountProfile, "seat2");
      assert.equal(observedWorkspaceCalls[1]?.model, "gpt-5-codex");
      assert.ok(observedWorkspaceCalls[1]?.prompt.includes("Completed Phase 1: drafted phase1-findings.md"));
      assert.ok(observedWorkspaceCalls[1]?.prompt.includes("phase1-findings.md"));
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it("saves a durable continuation checkpoint when an account runs out of credits and resumes cleanly after manual switch to another model (codex -> claude)", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-manual-switch-resume-"));
    let claudeReceivedPrompt = "";
    const mockDelegate = new MockSubscriptionCliExecutor();

    const manualSwitchExecutor: SubscriptionCliExecutor = {
      async checkAuthStatus(cli: CliProvider, accountProfile?: string): Promise<AuthCheckResult> {
        return { cli, accountProfile, authenticated: true, detail: "ok", loginHint: "" };
      },
      async executeStructured(req: StructuredExecutionRequest): Promise<unknown> {
        return mockDelegate.executeStructured(req);
      },
      async executeWorkspaceAgent(req: WorkspaceExecutionRequest): Promise<WorkspaceExecutionResult> {
        if (req.cli === "codex") {
          fs.writeFileSync(
            path.join(req.workspaceDir, "partial-report.md"),
            "# Partial Report (75% done)\n",
            "utf8",
          );
          throw new CliExecutionError({
            message: "Out of credits on codex account.",
            cli: "codex",
            exitCode: 1,
            partialStdout: "Finished sections 1-3 in partial-report.md; section 4 remaining.",
          });
        }
        claudeReceivedPrompt = req.prompt;
        return {
          summaryText: "Claude resumed from Codex checkpoint and completed section 4.",
          durationMs: 10,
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
            id: "item-a",
            title: "Urgent Renewal Review",
            source: "crm",
            status: "open",
            updatedAt: "2026-12-18T09:00:00Z",
            evidence: [{ id: "ev-a", timestamp: "2026-12-18T09:00:00Z", author: "crm", text: "Urgent" }],
          },
        ]),
        "utf8",
      );

      // 1. Run 1 starts on codex (NO auto-fallback configured) -> evaluates SQLite batch, writes partial-report.md, then hits out-of-credits!
      const cfg1 = loadConfig({
        AGENT_SLUG: "continuous-agent",
        AGENT_CLI: "codex",
        AGENT_MODE: "hybrid",
        AGENT_REPO_DIR: tmpRepo,
        AGENT_SIGNALS_FILE: "agent/sample-signals.json",
        AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
        STORAGE_BACKEND: "local",
        UI_ENABLED: "false",
      });

      await assert.rejects(
        () =>
          runAgentPipeline({
            config: cfg1,
            executor: manualSwitchExecutor,
            runId: "20261218T101500Z",
          }),
        /Out of credits/,
      );

      // Verify durable continuation checkpoint was saved to storage AND workspace/.memory/CONTINUATION.md!
      const storage = createStorageAdapter(cfg1);
      const savedCp = await loadContinuationCheckpoint({ storage });
      assert.ok(savedCp);
      assert.equal(savedCp?.fromCli, "codex");
      assert.ok(savedCp?.modifiedWorkspaceFiles.includes("partial-report.md"));
      assert.ok(savedCp?.rescuedPartialOutput.includes("Finished sections 1-3"));
      assert.ok(
        fs.existsSync(path.join(tmpRepo, "agent", "workspace", ".memory", "CONTINUATION.md")),
      );

      // 2. User switches account/model to "claude" via switchConfiguredAgentAccount and resumes!
      const switched = switchConfiguredAgentAccount(tmpRepo, "claude");
      assert.equal(switched.target.cli, "claude");

      const cfg2 = loadConfig({
        AGENT_SLUG: "continuous-agent",
        AGENT_CLI: switched.target.cli,
        AGENT_MODE: "hybrid",
        AGENT_REPO_DIR: tmpRepo,
        AGENT_SIGNALS_FILE: "agent/sample-signals.json",
        AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
        STORAGE_BACKEND: "local",
        UI_ENABLED: "false",
      });

      const resumedRes = await runAgentPipeline({
        config: cfg2,
        executor: manualSwitchExecutor,
        runId: "20261218T102000Z",
      });

      assert.equal(resumedRes.status, "completed");
      assert.equal(resumedRes.resumedFromCheckpoint, true);
      // Item evaluation from Run 1 was 100% reused from SQLite step_cache (0 re-work!)
      assert.equal(resumedRes.cacheHits, 1);
      assert.equal(resumedRes.evaluatedCount, 0);
      // Claude received Codex's rescued progress & modified file list!
      assert.ok(claudeReceivedPrompt.includes("RESUME UNFINISHED WORK"));
      assert.ok(claudeReceivedPrompt.includes("Finished sections 1-3 in partial-report.md"));
      assert.ok(claudeReceivedPrompt.includes("partial-report.md"));

      // Checkpoint is automatically cleared once the task finishes cleanly!
      const afterClear = await loadContinuationCheckpoint({ storage });
      assert.equal(afterClear, null);
      assert.ok(
        !fs.existsSync(path.join(tmpRepo, "agent", "workspace", ".memory", "CONTINUATION.md")),
      );
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});
