import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it, type TestContext } from "node:test";
import { promisify } from "node:util";
import { runAgentPipeline } from "../src/agent/pipeline.ts";
import { recordWatchdogRunSuccess, runWatchdogHealthCheck, type WatchdogStatusReport } from "../src/agent/watchdog.ts";
import {
  collectTableRowDiffSignals,
  parseDelimitedTableText,
} from "../src/agent/table-rows.ts";
import {
  createStarterWorkflowSpec,
  runComposableWorkflow,
  validateWorkflowSpec,
  type WorkflowSpec,
} from "../src/agent/workflow.ts";
import {
  buildSubscriptionSafeEnv,
  CliExecutionError,
  FailoverSubscriptionCliExecutor,
  isFailoverEligibleError,
  summarizeCliFailureDetail,
  type SubscriptionCliExecutor,
  type WorkspaceExecutionRequest,
  type WorkspaceExecutionResult,
} from "../src/cli-runner/index.ts";
import { loadConfig } from "../src/config.ts";
import { executeLiftoffMcpTool } from "../src/mcp/server.ts";
import {
  checkLiftoffUpdate,
  compareSemverVersions,
  formatCliUpdateBanner,
  readCachedUpdateAdvisory,
  runLiftoffUpgrade,
} from "../src/onboarding/update-checker.ts";
import { AgentDatabase } from "../src/storage/db.ts";
import { GcsStorageAdapter } from "../src/storage/gcs.ts";
import { LocalStorageAdapter, STORAGE_KEYS } from "../src/storage/index.ts";

function makeTempDir(t: TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe("VM Production Feedback Round 2, Update Notifier, Row-Diff Tables & Composable Workflow Engine", () => {
  it("1. preserves AGENT_CLI_KEEP_ENV connector vars while still stripping AI billing and LiftOff control-plane secrets", () => {
    const cleaned = buildSubscriptionSafeEnv({
      PATH: "/usr/bin",
      ANTHROPIC_API_KEY: "sk-ant-metered",
      OPENAI_API_KEY: "sk-openai-metered",
      UI_AUTH_TOKEN: "liftoff-ui-secret",
      LIFTOFF_VAULT_KEY: "liftoff-vault-master",
      GOOGLE_OAUTH_ACCESS_TOKEN_FILE: "/run/liftoff/gcs.token",
      CLICKUP_API_TOKEN: "pk_clickup_team_token",
      SLACK_READ_TOKEN: "xoxb-slack-workspace-token",
      HUBSPOT_ACCESS_TOKEN: "pat-na1-should-be-stripped",
      AGENT_CLI_KEEP_ENV:
        "CLICKUP_API_TOKEN, SLACK_READ_TOKEN, UI_AUTH_TOKEN, LIFTOFF_VAULT_KEY, ANTHROPIC_API_KEY, GOOGLE_OAUTH_ACCESS_TOKEN_FILE",
    });

    assert.equal(cleaned.CLICKUP_API_TOKEN, "pk_clickup_team_token");
    assert.equal(cleaned.SLACK_READ_TOKEN, "xoxb-slack-workspace-token");
    assert.equal(cleaned.HUBSPOT_ACCESS_TOKEN, undefined);
    assert.equal(cleaned.ANTHROPIC_API_KEY, undefined);
    assert.equal(cleaned.OPENAI_API_KEY, undefined);
    assert.equal(cleaned.UI_AUTH_TOKEN, undefined);
    assert.equal(cleaned.LIFTOFF_VAULT_KEY, undefined);
    assert.equal(cleaned.GOOGLE_OAUTH_ACCESS_TOKEN_FILE, undefined);
  });

  it("2 & 3. supports GOOGLE_OAUTH_ACCESS_TOKEN_FILE rotation, port-53 GCE DNS firewall rule, and AGENT_WORKSPACE_PROMPT(_FILE)", async (t) => {
    const root = makeTempDir(t, "liftoff-gcs-prompt-");
    const setupScript = fs.readFileSync(path.resolve("deploy/setup-runner-vm.sh"), "utf8");
    assert.match(setupScript, /--dport 53 -m owner --uid-owner agent -j ACCEPT/);

    // Verify GOOGLE_OAUTH_ACCESS_TOKEN_FILE is re-read fresh on every GCS call
    const tokenFile = path.join(root, "gcs-rotating.token");
    fs.writeFileSync(tokenFile, "ya29.rotated-token-1\n", "utf8");
    const prevEnvFile = process.env.GOOGLE_OAUTH_ACCESS_TOKEN_FILE;
    const origFetch = globalThis.fetch;
    const seenAuthHeaders: string[] = [];
    process.env.GOOGLE_OAUTH_ACCESS_TOKEN_FILE = tokenFile;
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      const hdrs = init?.headers as Record<string, string> | undefined;
      seenAuthHeaders.push(hdrs?.Authorization ?? "");
      return new Response(null, { status: 404 });
    }) as typeof fetch;

    try {
      const gcs = new GcsStorageAdapter("test-bucket");
      await gcs.statObject("db/agent.db");
      fs.writeFileSync(tokenFile, "ya29.rotated-token-2\n", "utf8");
      await gcs.statObject("db/agent.db");
      assert.deepEqual(seenAuthHeaders, [
        "Bearer ya29.rotated-token-1",
        "Bearer ya29.rotated-token-2",
      ]);
    } finally {
      globalThis.fetch = origFetch;
      if (prevEnvFile === undefined) delete process.env.GOOGLE_OAUTH_ACCESS_TOKEN_FILE;
      else process.env.GOOGLE_OAUTH_ACCESS_TOKEN_FILE = prevEnvFile;
    }

    // Verify pure workspace mode omits "Evaluated Items (0)" and honors AGENT_WORKSPACE_PROMPT_FILE
    const repoDir = path.join(root, "repo");
    const wsDir = path.join(repoDir, "agent", "workspace");
    fs.mkdirSync(wsDir, { recursive: true });
    fs.writeFileSync(path.join(repoDir, "agent", "RUBRIC.md"), "# Rubric\n", "utf8");
    const promptFile = path.join(repoDir, "agent", "PROMPT.md");
    fs.writeFileSync(promptFile, "Score all 61 retention clients and write scores.json.", "utf8");

    const capturedPrompts: string[] = [];
    const spyExec: SubscriptionCliExecutor = {
      async checkAuthStatus(cli) {
        return { cli, authenticated: true, detail: "ok", loginHint: "" };
      },
      async executeStructured() {
        return {};
      },
      async executeWorkspaceAgent(req): Promise<WorkspaceExecutionResult> {
        capturedPrompts.push(req.prompt);
        return { summaryText: "Scored 61/61 clients.", durationMs: 15 };
      },
    };

    const cfgDefaultWs = loadConfig({
      AGENT_REPO_DIR: repoDir,
      AGENT_DATA_DIR: path.join(root, "data1"),
      AGENT_CLI: "claude",
      AGENT_MODE: "workspace",
      AGENT_SIGNALS_FILE: "",
      STORAGE_BACKEND: "local",
    });
    fs.writeFileSync(
      path.join(repoDir, "agent", "connectors.json"),
      '{"useSampleSignalsWhenEmpty":false,"sources":[],"notifications":[],"mcpServers":[]}\n',
      "utf8",
    );
    await runAgentPipeline({ config: cfgDefaultWs, executor: spyExec });
    assert.equal(capturedPrompts[0]?.includes("Evaluated Items (0)"), false);

    const cfgCustomPrompt = loadConfig({
      AGENT_REPO_DIR: repoDir,
      AGENT_DATA_DIR: path.join(root, "data2"),
      AGENT_CLI: "claude",
      AGENT_MODE: "workspace",
      AGENT_WORKSPACE_PROMPT_FILE: promptFile,
      STORAGE_BACKEND: "local",
    });
    await runAgentPipeline({ config: cfgCustomPrompt, executor: spyExec });
    assert.ok(capturedPrompts[1]?.includes("Score all 61 retention clients and write scores.json."));
  });

  it("4. detects stdout-only subscription spend/5-hour limits across CLIs, triggers seat failover, and writes CONTINUATION.md", async (t) => {
    const claudeLimitStdout = JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: true,
      result:
        "You've hit your individual spend limit — your 5-hour limit resets at 4:00 PM America/New_York.",
    });

    const detail = summarizeCliFailureDetail("", claudeLimitStdout);
    assert.match(detail, /hit your individual spend limit/);

    const stdoutOnlyErr = new CliExecutionError({
      message: `claude workspace run failed (exit 1): ${detail}`,
      cli: "claude",
      accountProfile: "seat1",
      exitCode: 1,
      partialStdout: `Scored 43 of 61 clients...\n${claudeLimitStdout}`,
      stderr: "",
    });
    assert.equal(isFailoverEligibleError(stdoutOnlyErr), true);

    // Even if message had empty stderr before detail extraction, partialStdout tail still catches explicit limit text
    const rawEmptyStderrErr = new CliExecutionError({
      message: "claude workspace run failed (exit 1): ",
      cli: "claude",
      accountProfile: "seat1",
      exitCode: 1,
      partialStdout: "Scored 43 of 61 clients...\nYou've hit your individual spend limit, your 5-hour limit resets at 4pm.",
      stderr: "",
    });
    assert.equal(isFailoverEligibleError(rawEmptyStderrErr), true);

    // Non-limit script crash with incidental word "capacity" earlier in logs must NOT falsely trigger failover
    const syntaxCrashErr = new CliExecutionError({
      message: "claude workspace run failed (exit 1): SyntaxError: Unexpected token '}'",
      cli: "claude",
      exitCode: 1,
      partialStdout: "Client note: our warehouse is at capacity.\n",
      stderr: "SyntaxError: Unexpected token '}'",
    });
    assert.equal(isFailoverEligibleError(syntaxCrashErr), false);

    // Verify FailoverSubscriptionCliExecutor switches from claude:seat1 -> claude:seat2 and rescues partial work
    const root = makeTempDir(t, "liftoff-failover-stdout-");
    const wsDir = path.join(root, "ws");
    fs.mkdirSync(wsDir, { recursive: true });
    const attemptedProfiles: string[] = [];

    const innerExec: SubscriptionCliExecutor = {
      async checkAuthStatus(cli, accountProfile) {
        return { cli, accountProfile, authenticated: true, detail: "ok", loginHint: "" };
      },
      async executeStructured() {
        return {};
      },
      async executeWorkspaceAgent(req: WorkspaceExecutionRequest): Promise<WorkspaceExecutionResult> {
        attemptedProfiles.push(`${req.cli}:${req.accountProfile ?? "default"}`);
        if (req.accountProfile === "seat1") {
          throw stdoutOnlyErr;
        }
        assert.match(req.prompt, /Interrupted Task Continuation Handoff/);
        assert.match(req.prompt, /Scored 43 of 61 clients/);
        return { summaryText: "Completed remaining 18 clients on seat2.", durationMs: 25 };
      },
    };

    const failover = new FailoverSubscriptionCliExecutor({
      inner: innerExec,
      primaryCli: "claude",
      primaryAccountProfile: "seat1",
      fallbackTargets: [{ cli: "claude", accountProfile: "seat2" }],
    });

    const rescued = await failover.executeWorkspaceAgent({
      cli: "claude",
      accountProfile: "seat1",
      prompt: "Score all 61 clients",
      workspaceDir: wsDir,
      sandbox: "workspace-write",
    });
    assert.deepEqual(attemptedProfiles, ["claude:seat1", "claude:seat2"]);
    assert.equal(rescued.summaryText, "Completed remaining 18 clients on seat2.");
    assert.equal(failover.failoverEvents.length, 1);
  });

  it("5. checks SemVer updates with 6h caching, surfaces MCP updateAdvisory for AI models, and previews VM upgrades", async (t) => {
    assert.equal(compareSemverVersions("0.9.0-beta.5", "0.9.0-beta.17"), -1);
    assert.equal(compareSemverVersions("0.9.0-beta.18", "0.9.0"), -1);
    assert.equal(compareSemverVersions("0.9.0", "0.9.0-beta.18"), 1);
    assert.equal(compareSemverVersions("0.9.0-beta.18", "0.9.0-beta.18"), 0);

    const root = makeTempDir(t, "liftoff-update-check-");
    const repoDir = path.join(root, "agent-repo");
    const homeDir = path.join(root, "home");
    const cacheFilePath = path.join(homeDir, ".liftoff", "update-check.json");
    fs.mkdirSync(repoDir, { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, "agent.config.env"),
      [
        'AGENT_SLUG="retention-agent"',
        'DEPLOY_TARGET="gcp"',
        'GCP_PROJECT_ID="acme-prod-123"',
        'GCP_REGION="us-east1"',
      ].join("\n"),
      "utf8",
    );

    let networkCalls = 0;
    const mockFetch = (async () => {
      networkCalls += 1;
      return new Response(JSON.stringify({ version: "0.9.5" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const report1 = await checkLiftoffUpdate({
      currentVersion: "0.9.0-beta.5",
      repoDir,
      homeDir,
      cacheFilePath,
      fetchImpl: mockFetch,
    });
    assert.equal(report1.updateAvailable, true);
    assert.equal(report1.latestVersion, "0.9.5");
    assert.equal(report1.fromCache, false);
    assert.equal(networkCalls, 1);
    assert.match(report1.vmUpgradeCommand ?? "", /gcloud compute ssh retention-agent-runner/);
    assert.match(report1.assistantAdvisory ?? "", /LiftOff 0\.9\.5 is available/);
    assert.match(formatCliUpdateBanner(report1), /0\.9\.0-beta\.5 -> 0\.9\.5/);

    // Second call uses 6-hour cache with zero network requests
    const report2 = await checkLiftoffUpdate({
      currentVersion: "0.9.0-beta.5",
      repoDir,
      homeDir,
      cacheFilePath,
      fetchImpl: mockFetch,
    });
    assert.equal(report2.fromCache, true);
    assert.equal(networkCalls, 1);

    // Synchronous cached advisory for MCP / UI / Weekly Digest
    const syncAdv = readCachedUpdateAdvisory({
      currentVersion: "0.9.0-beta.5",
      repoDir,
      homeDir,
      cacheFilePath,
    });
    assert.ok(syncAdv?.updateAvailable);

    const dryUpgrade = await runLiftoffUpgrade({
      repoDir,
      homeDir,
      upgradeVm: true,
      dryRun: true,
      fetchImpl: mockFetch,
    });
    assert.equal(dryUpgrade.action, "dry_run");
    assert.equal(dryUpgrade.executedCommands.length, 1);

    // MCP tool liftoff_check_update works directly for Claude / ChatGPT / Codex / Gemini
    const mcpCheck = await executeLiftoffMcpTool(
      "liftoff_check_update",
      { force: false },
      { cwd: repoDir, homeDir },
    );
    assert.ok(!mcpCheck.isError);
    const parsedMcp = JSON.parse(mcpCheck.content[0]!.text) as { latestVersion: string };
    assert.equal(parsedMcp.latestVersion, "0.9.5");
  });

  it("6. tracks generic row-diff tables and executes composable workflow.json with isolated git worktrees, shell-safe scripts, gates, and step_cache", async (t) => {
    const root = makeTempDir(t, "liftoff-composable-wf-");
    const repoDir = path.join(root, "agent-project");
    const targetCodeRepo = path.join(root, "target-code-repo");
    const dataDir = path.join(repoDir, ".agent-data");
    fs.mkdirSync(path.join(repoDir, "agent", "workspace"), { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(targetCodeRepo, { recursive: true });

    // Initialize real git repository for git-worktree isolation test
    execFileSync("git", ["init", "-b", "main"], { cwd: targetCodeRepo, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "bot@example.com"], { cwd: targetCodeRepo });
    execFileSync("git", ["config", "user.name", "LiftOff Bot"], { cwd: targetCodeRepo });
    fs.writeFileSync(path.join(targetCodeRepo, "README.md"), "# Service Repo\n", "utf8");
    execFileSync("git", ["add", "README.md"], { cwd: targetCodeRepo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: targetCodeRepo, stdio: "ignore" });

    assert.equal(parseDelimitedTableText('id,title\n1,"Fix, comma"\n').length, 2);
    assert.ok(validateWorkflowSpec(createStarterWorkflowSpec("table-to-code")));

    // Write CSV sheet with 2 ready rows (including shell metacharacters in title to prove shell:false safety!) and 1 draft row
    const csvPath = path.join(repoDir, "tasks.csv");
    fs.writeFileSync(
      csvPath,
      [
        "id,title,repo,status",
        'T-101,"Fix retry logic; $(echo PWNED)",acme/service,ready',
        'T-102,"Add timeout metric",acme/service,ready',
        'T-103,"Unfinished spec",acme/service,draft',
      ].join("\n"),
      "utf8",
    );

    const db = new AgentDatabase(path.join(dataDir, "agent.db"));
    t.after(() => db.close());

    // Verify generic row-diff cursor on Airtable & Notion DB via injected fetchImpl
    process.env.TEST_AT_PAT = "pat_test_12345";
    t.after(() => {
      delete process.env.TEST_AT_PAT;
    });
    const atRun1 = await collectTableRowDiffSignals({
      repoDir,
      db,
      source: {
        id: "at-tasks2",
        type: "table-rows",
        provider: "airtable",
        baseId: "app123",
        tableId: "tbl456",
        tokenEnvVar: "TEST_AT_PAT",
      },
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            records: [{ id: "recA", fields: { Title: "Airtable Task", Owner: "@ops" } }],
          }),
          { status: 200 },
        )) as unknown as typeof fetch,
    });
    assert.equal(atRun1.length, 1);
    assert.equal(atRun1[0]?.fields?.Title, "Airtable Task");

    const atRun2Unchanged = await collectTableRowDiffSignals({
      repoDir,
      db,
      source: {
        id: "at-tasks2",
        type: "table-rows",
        provider: "airtable",
        baseId: "app123",
        tableId: "tbl456",
        tokenEnvVar: "TEST_AT_PAT",
      },
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            records: [{ id: "recA", fields: { Title: "Airtable Task", Owner: "@ops" } }],
          }),
          { status: 200 },
        )) as unknown as typeof fetch,
    });
    assert.equal(atRun2Unchanged.length, 0, "Unchanged Airtable rows must not re-trigger");

    // Build composable workflow: CSV row-diff -> Node issue recorder script (shell:false) -> Parallel git-worktree coding agents -> Gate -> Emit
    const issueLogPath = path.join(root, "created-issues.jsonl");
    const issueScript = path.join(root, "create-issue.mjs");
    fs.writeFileSync(
      issueScript,
      [
        'import fs from "node:fs";',
        "const [outFile, itemId, title, repo] = process.argv.slice(2);",
        "fs.appendFileSync(outFile, JSON.stringify({ itemId, title, repo }) + '\\n');",
        "console.log(JSON.stringify({ issueNumber: itemId === 'sheet-T-101' ? 101 : 102, title }));",
      ].join("\n"),
      "utf8",
    );

    const spec: WorkflowSpec = {
      version: 1,
      name: "Sheet to Isolated Worktree Coding Agents",
      maxConcurrency: 2,
      steps: [
        {
          id: "sheet",
          kind: "collect",
          table: {
            id: "sheet",
            type: "table-rows",
            provider: "csv",
            filePath: csvPath,
            idColumn: "id",
            titleColumn: "title",
            filterColumn: "status",
            filterEquals: "ready",
          },
        },
        {
          id: "create_issue",
          kind: "script",
          forEach: "{{steps.sheet.items}}",
          command: process.execPath,
          args: [
            issueScript,
            issueLogPath,
            "{{item.id}}",
            "{{item.title}}",
            "{{item.fields.repo}}",
          ],
          parseJson: true,
          cache: true,
        },
        {
          id: "code_agent",
          kind: "agent",
          sandbox: "workspace-write",
          isolation: "git-worktree",
          repoPath: targetCodeRepo,
          branchTemplate: "liftoff/{{item.id}}",
          forEach: "{{steps.sheet.items}}",
          concurrency: 2,
          prompt: "Implement {{item.title}} on branch {{worktree.branch}}",
          cache: true,
        },
        {
          id: "gate_check",
          kind: "gate",
          gateType: "trust-dial",
          title: "Approve {{steps.sheet.count}} coding branch(es)",
        },
        {
          id: "done",
          kind: "emit",
          sink: "summary",
          template: "Completed {{steps.sheet.count}} coding worktree(s).",
        },
      ],
    };

    const worktreeCalls: Array<{ dir: string; prompt: string }> = [];
    const worktreeExec: SubscriptionCliExecutor = {
      async checkAuthStatus(cli) {
        return { cli, authenticated: true, detail: "ok", loginHint: "" };
      },
      async executeStructured() {
        return { summary: "ok" };
      },
      async executeWorkspaceAgent(req): Promise<WorkspaceExecutionResult> {
        worktreeCalls.push({ dir: req.workspaceDir, prompt: req.prompt });
        // Each parallel agent writes and commits in its own isolated git worktree without colliding!
        const fileName = req.prompt.includes("T-101") ? "fix-101.txt" : "fix-102.txt";
        fs.writeFileSync(path.join(req.workspaceDir, fileName), req.prompt, "utf8");
        execFileSync("git", ["add", fileName], { cwd: req.workspaceDir });
        execFileSync("git", ["commit", "-m", `Implement ${fileName}`], {
          cwd: req.workspaceDir,
          stdio: "ignore",
        });
        return { summaryText: `Committed ${fileName}`, durationMs: 10 };
      },
    };

    // Run 1 under default approval Trust Dial -> executes script + isolated git worktrees, then holds at gate_check and stages /actions!
    const cfgApproval = loadConfig({
      AGENT_REPO_DIR: repoDir,
      AGENT_DATA_DIR: dataDir,
      AGENT_CLI: "claude",
      AGENT_MODE: "workflow",
      AGENT_SANDBOX: "workspace-write",
      AGENT_TRUST_MODE: "approval",
      STORAGE_BACKEND: "local",
    });
    const runDir1 = path.join(cfgApproval.runsDir, "wf-run-1");
    fs.mkdirSync(runDir1, { recursive: true });

    const resHeld = await runComposableWorkflow({
      config: cfgApproval,
      spec,
      runId: "wf-run-1",
      runDir: runDir1,
      db,
      executor: worktreeExec,
    });
    assert.equal(resHeld.status, "held");
    assert.equal(resHeld.stagedActions.length, 1);
    assert.equal(worktreeCalls.length, 2);
    assert.notEqual(
      worktreeCalls[0]?.dir,
      worktreeCalls[1]?.dir,
      "Parallel agents must run in distinct isolated git worktrees",
    );

    // Verify shell metacharacters in CSV title were passed literally (no shell injection!)
    const loggedIssues = fs
      .readFileSync(issueLogPath, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { itemId: string; title: string });
    assert.equal(loggedIssues.length, 2);
    assert.equal(
      loggedIssues.find((i) => i.itemId === "sheet-T-101")?.title,
      "Fix retry logic; $(echo PWNED)",
    );

    // Verify git branches exist in targetCodeRepo while main remained untouched
    const branches = execFileSync("git", ["branch", "--list"], {
      cwd: targetCodeRepo,
      encoding: "utf8",
    });
    assert.match(branches, /liftoff\/sheet-T-101/);
    assert.match(branches, /liftoff\/sheet-T-102/);
    assert.equal(fs.existsSync(path.join(targetCodeRepo, "fix-101.txt")), false);

    // Run 2: graduate Trust Dial to autopilot and flip T-103 from draft -> ready (T-101 & T-102 stay unchanged!)
    fs.writeFileSync(
      csvPath,
      [
        "id,title,repo,status",
        'T-101,"Fix retry logic; $(echo PWNED)",acme/service,ready',
        'T-102,"Add timeout metric",acme/service,ready',
        'T-103,"Ship newly ready feature",acme/service,ready',
      ].join("\n"),
      "utf8",
    );
    const cfgAutopilot = loadConfig({
      AGENT_REPO_DIR: repoDir,
      AGENT_DATA_DIR: dataDir,
      AGENT_CLI: "claude",
      AGENT_MODE: "workflow",
      AGENT_SANDBOX: "workspace-write",
      AGENT_TRUST_MODE: "autopilot",
      STORAGE_BACKEND: "local",
    });
    const runDir2 = path.join(cfgAutopilot.runsDir, "wf-run-2");
    fs.mkdirSync(runDir2, { recursive: true });
    const resAuto = await runComposableWorkflow({
      config: cfgAutopilot,
      spec,
      runId: "wf-run-2",
      runDir: runDir2,
      db,
      executor: worktreeExec,
    });
    assert.equal(resAuto.status, "completed");
    assert.equal(resAuto.items.length, 1, "Only newly ready row T-103 should emit");
    assert.equal(resAuto.items[0]?.itemId, "sheet-T-103");
    assert.equal(loggedIssues.length + 1, 3);
    assert.match(resAuto.executiveSummary, /Completed 1 coding worktree/);
  });

  it("7. dispatches unattended Watchdog runtime-update alerts at most once per release without degrading healthy state, and shares cache with Python CLI", async (t) => {
    const root = makeTempDir(t, "liftoff-watchdog-upd-");
    const repoDir = path.join(root, "repo");
    const dataDir = path.join(root, "data");
    fs.mkdirSync(path.join(repoDir, "agent", "workspace"), { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });

    const receivedWebhooks: Array<{ text?: string; issues?: Array<{ kind: string; severity: string }> }> = [];
    const webhookServer = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      receivedWebhooks.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      res.writeHead(200, { "Content-Type": "application/json" }).end('{"ok":true}');
    });
    webhookServer.listen(0, "127.0.0.1");
    await once(webhookServer, "listening");
    t.after(() => webhookServer.close());
    const webhookPort = (webhookServer.address() as AddressInfo).port;

    let publishedLatest = "0.9.5";
    const registryServer = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ name: "@tntgrowth/liftoff", version: publishedLatest }));
    });
    registryServer.listen(0, "127.0.0.1");
    await once(registryServer, "listening");
    t.after(() => registryServer.close());
    const registryPort = (registryServer.address() as AddressInfo).port;
    const registryUrl = `http://127.0.0.1:${registryPort}/latest`;

    const storage = new LocalStorageAdapter(path.join(root, "bucket"));
    const cfg = loadConfig({
      AGENT_SLUG: "retention-vm",
      AGENT_NAME: "Retention VM",
      AGENT_CLI: "mock",
      AGENT_REPO_DIR: repoDir,
      AGENT_DATA_DIR: dataDir,
      STORAGE_BACKEND: "local",
      AGENT_TRUST_MODE: "autopilot",
      WATCHDOG_ENABLED: "true",
      AGENT_UPDATE_ALERTS: "true",
      WATCHDOG_COOLDOWN_MINUTES: "0",
      WATCHDOG_ALERT_WEBHOOK_URL: `http://127.0.0.1:${webhookPort}/alert`,
    });
    const cacheFile = path.join(root, "upd-cache.json");

    // Run 1: 0.9.0-beta.5 -> 0.9.5 sends exactly 1 info alert while keeping state === "healthy"
    await recordWatchdogRunSuccess({
      config: cfg,
      storage,
      runId: "run-1",
      finishedAt: new Date().toISOString(),
      updateCheckOptions: {
        currentVersion: "0.9.0-beta.5",
        cacheFilePath: cacheFile,
        registryUrl,
        forceCheck: true,
      },
    });
    assert.equal(receivedWebhooks.length, 1);
    assert.match(receivedWebhooks[0]?.text ?? "", /\[Runtime Update\]/);
    assert.match(receivedWebhooks[0]?.text ?? "", /0\.9\.5/);
    const wdObj1 = await storage.getObject(STORAGE_KEYS.watchdogStatus);
    const wdStatus1 = JSON.parse(wdObj1!.data.toString("utf8")) as WatchdogStatusReport;
    assert.equal(wdStatus1.state, "healthy");
    assert.equal(wdStatus1.runtimeUpdate?.latestVersion, "0.9.5");

    // Run 2 + standalone health check on same release 0.9.5: 0 duplicate alerts even with cooldown=0!
    await recordWatchdogRunSuccess({
      config: cfg,
      storage,
      runId: "run-2",
      finishedAt: new Date().toISOString(),
      updateCheckOptions: {
        currentVersion: "0.9.0-beta.5",
        cacheFilePath: cacheFile,
        registryUrl,
        forceCheck: true,
      },
    });
    const mockAuthExec: SubscriptionCliExecutor = {
      async checkAuthStatus(cli) {
        return { cli, authenticated: true, detail: "ok", loginHint: "" };
      },
      async executeStructured() {
        return {};
      },
      async executeWorkspaceAgent() {
        return { summaryText: "ok", durationMs: 1 };
      },
    };
    const wdHealth = await runWatchdogHealthCheck({
      config: cfg,
      storage,
      executor: mockAuthExec,
      updateCheckOptions: {
        currentVersion: "0.9.0-beta.5",
        cacheFilePath: cacheFile,
        registryUrl,
        forceCheck: true,
      },
    });
    assert.equal(wdHealth.state, "healthy");
    assert.equal(receivedWebhooks.length, 1, "Same release 0.9.5 must not re-alert");

    // New release 0.9.6: dispatches 1 fresh alert!
    publishedLatest = "0.9.6";
    await recordWatchdogRunSuccess({
      config: cfg,
      storage,
      runId: "run-3",
      finishedAt: new Date().toISOString(),
      updateCheckOptions: {
        currentVersion: "0.9.0-beta.5",
        cacheFilePath: cacheFile,
        registryUrl,
        forceCheck: true,
      },
    });
    assert.equal(receivedWebhooks.length, 2);
    assert.match(receivedWebhooks[1]?.text ?? "", /0\.9\.6/);

    // Opt-out via AGENT_UPDATE_ALERTS="false" suppresses runtime update checks
    publishedLatest = "0.9.7";
    const cfgMuted = loadConfig({
      AGENT_SLUG: "retention-vm",
      AGENT_NAME: "Retention VM",
      AGENT_CLI: "mock",
      AGENT_REPO_DIR: repoDir,
      AGENT_DATA_DIR: dataDir,
      STORAGE_BACKEND: "local",
      AGENT_TRUST_MODE: "autopilot",
      WATCHDOG_ENABLED: "true",
      AGENT_UPDATE_ALERTS: "false",
      WATCHDOG_COOLDOWN_MINUTES: "0",
      WATCHDOG_ALERT_WEBHOOK_URL: `http://127.0.0.1:${webhookPort}/alert`,
    });
    await recordWatchdogRunSuccess({
      config: cfgMuted,
      storage,
      runId: "run-4",
      finishedAt: new Date().toISOString(),
      updateCheckOptions: {
        currentVersion: "0.9.0-beta.5",
        cacheFilePath: cacheFile,
        registryUrl,
        forceCheck: true,
      },
    });
    assert.equal(receivedWebhooks.length, 2);

    // Verify Python CLI runtime SemVer check + shared cache file compatibility (PEP-440 0.9.0b5 < 0.9.7)
    if (process.platform !== "win32") {
      const pyCacheFile = path.join(root, "py-shared-cache.json");
      const { stdout: pyOut } = await promisify(execFile)(
        "python3",
        [path.resolve("python/liftoff_runtime/cli.py"), "upgrade", "--check", "--json"],
        {
          cwd: repoDir,
          encoding: "utf8",
          env: {
            ...process.env,
            PYTHONPATH: path.resolve("python"),
            LIFTOFF_REGISTRY_URL: registryUrl,
            LIFTOFF_CURRENT_VERSION_OVERRIDE: "0.9.0b5",
            LIFTOFF_UPDATE_CACHE_FILE: pyCacheFile,
          },
        },
      );
      const pyJson = JSON.parse(pyOut) as {
        runtime: string;
        updateAvailable: boolean;
        latestVersion: string;
      };
      assert.equal(pyJson.runtime, "python");
      assert.equal(pyJson.updateAvailable, true);
      assert.equal(pyJson.latestVersion, "0.9.7");

      const nodeReadsPyCache = readCachedUpdateAdvisory({
        currentVersion: "0.9.0-beta.5",
        cacheFilePath: pyCacheFile,
      });
      assert.equal(nodeReadsPyCache?.latestVersion, "0.9.7");
    }
  });
});
