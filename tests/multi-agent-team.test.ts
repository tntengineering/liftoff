import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { runAgentPipeline } from "../src/agent/pipeline.ts";
import {
  MockSubscriptionCliExecutor,
  type StructuredExecutionRequest,
  type SubscriptionCliExecutor,
  type WorkspaceExecutionRequest,
  type WorkspaceExecutionResult,
} from "../src/cli-runner/executor.ts";
import { type CliProvider, loadConfig } from "../src/config.ts";
import { startUiServer } from "../src/server/serve.ts";

describe("Multi-Agent Team Mode (Orchestrator -> Implementers -> QA Reviewer)", () => {
  it("mixes Claude/Codex/Gemini per role, isolates sandboxes, runs QA revision loop, and renders UI trace", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-team-e2e-"));
    const prevTeamFile = process.env.AGENT_TEAM_FILE;
    try {
      const customTeamFile = path.join(tmpDir, "team.json");
      fs.writeFileSync(
        customTeamFile,
        JSON.stringify(
          {
            maxConcurrency: 2,
            maxRevisionRounds: 1,
            orchestrator: { cli: "claude", sandbox: "read-only" },
            implementers: {
              implementer: { cli: "codex", sandbox: "workspace-write" },
              researcher: { cli: "gemini", sandbox: "read-only" },
            },
            reviewer: { cli: "claude", sandbox: "read-only" },
          },
          null,
          2,
        ),
        "utf8",
      );
      process.env.AGENT_TEAM_FILE = customTeamFile;

      const mockBase = new MockSubscriptionCliExecutor();
      const checkedClis = new Set<CliProvider>();
      const workerClisUsed = new Set<CliProvider>();
      const workerSandboxDirs = new Set<string>();
      let rejectedSig101Once = false;
      let sawRevisionFeedbackInPrompt = false;

      const teamExecutor: SubscriptionCliExecutor = {
        async checkAuthStatus(cli: CliProvider) {
          checkedClis.add(cli);
          return { cli, authenticated: true, detail: "ok", loginHint: "" };
        },
        async executeStructured(req: StructuredExecutionRequest): Promise<unknown> {
          // Simulate Reviewer rejecting sig-101 on round 0 to trigger automatic 1-pass revision
          if (
            req.schema.properties?.approved &&
            req.prompt.includes("RAW EVIDENCE PACKET (sig-101)") &&
            !rejectedSig101Once
          ) {
            rejectedSig101Once = true;
            return {
              approved: false,
              verdict_summary: "Missing explicit connection-pool rollback verification step.",
              required_fixes: ["Add explicit connection-pool metric check after rollback."],
            };
          }
          return mockBase.executeStructured(req);
        },
        async executeWorkspaceAgent(
          req: WorkspaceExecutionRequest,
        ): Promise<WorkspaceExecutionResult> {
          workerClisUsed.add(req.cli);
          workerSandboxDirs.add(req.workspaceDir);
          if (req.prompt.includes("Add explicit connection-pool metric check after rollback.")) {
            sawRevisionFeedbackInPrompt = true;
          }
          return mockBase.executeWorkspaceAgent(req);
        },
      };

      const workspaceDir = path.join(tmpDir, "workspace");
      fs.mkdirSync(workspaceDir, { recursive: true });
      fs.writeFileSync(path.join(workspaceDir, "PLAYBOOK.md"), "# Team Playbook\n");

      const config = loadConfig({
        AGENT_SLUG: "team-agent",
        AGENT_NAME: "Multi-Agent Ops Team",
        AGENT_CLI: "claude",
        AGENT_MODE: "team",
        AGENT_REPO_DIR: process.cwd(),
        AGENT_SIGNALS_FILE: "agent/sample-signals.json",
        AGENT_WORKSPACE_DIR: workspaceDir,
        AGENT_DATA_DIR: tmpDir,
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "auto",
        UI_LOCAL_DEV_EMAIL: "lead@localhost",
        UI_ADMIN_EMAILS: "lead@localhost",
      });

      // 1. First team run: verifies all 3 provider CLIs, isolates sandboxes, and triggers 1 QA revision
      const run1 = await runAgentPipeline({
        config,
        executor: teamExecutor,
        runId: "20261217T120000Z",
      });
      assert.equal(run1.status, "completed");
      assert.equal(run1.itemsTotal, 3);
      assert.equal(run1.retriedCount, 1); // 1 Reviewer-triggered revision pass
      assert.equal(sawRevisionFeedbackInPrompt, true);

      assert.ok(checkedClis.has("claude"));
      assert.ok(checkedClis.has("codex"));
      assert.ok(checkedClis.has("gemini"));
      assert.ok(workerClisUsed.has("codex"));
      assert.ok(workerClisUsed.has("gemini"));
      assert.equal(workerSandboxDirs.size, 3); // 3 isolated per-item sandbox directories!

      // 2. Second team run with identical signals/rubric: 100% SQLite step_cache recovery (zero LLM calls)
      const run2 = await runAgentPipeline({
        config,
        executor: teamExecutor,
        runId: "20261217T130000Z",
      });
      assert.equal(run2.status, "completed");
      assert.equal(run2.evaluatedCount, 0);
      assert.ok(run2.cacheHits >= 7);

      // 3. Verify Web Dashboard renders Multi-Agent Execution Trace on /items/sig-101
      const ui = await startUiServer({ config, port: 0, host: "127.0.0.1" });
      try {
        const resp = await fetch(`http://127.0.0.1:${ui.port}/items/sig-101`);
        assert.equal(resp.status, 200);
        const html = await resp.text();
        assert.ok(html.includes("Multi-Agent Execution Trace"));
        assert.ok(html.includes("implementer"));
        assert.ok(html.includes("codex"));
        assert.ok(html.includes("1 revision(s)"));
      } finally {
        await ui.close();
      }
    } finally {
      if (prevTeamFile === undefined) {
        delete process.env.AGENT_TEAM_FILE;
      } else {
        process.env.AGENT_TEAM_FILE = prevTeamFile;
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
