import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { parseEnvFileContent } from "../src/config.ts";
import { resolveHarnessOpenModelEnv } from "../src/cli-runner/executor.ts";
import { executeLiftoffMcpTool, LIFTOFF_MCP_TOOLS } from "../src/mcp/server.ts";
import {
  BillingFailsafeBlockedError,
  configureStandaloneAgentSettings,
  runUnifiedCloudDeploy,
} from "../src/onboarding/deployer.ts";
import { resolveOpenModelSpec } from "../src/onboarding/open-models.ts";
import { parseHumanSchedule, shouldRunScheduledTick } from "../src/onboarding/schedule.ts";
import { parseVmToolpacks } from "../src/onboarding/vm-capabilities.ts";
import {
  buildVmHandoffSummary,
  persistVmHandoffArtifacts,
} from "../src/onboarding/vm-handoff.ts";
import {
  resolveCrossPlatformBash,
  resolveCrossPlatformSpawnSpec,
} from "../src/onboarding/windows-compat.ts";

describe("Standalone Open-Source Model VM & Decoupled Agent Setup", () => {
  it("resolves glm4:9b and open-weight shortcuts with accurate 8 GB VM sizing", () => {
    const glmSpec = resolveOpenModelSpec("glm4:9b");
    assert.equal(glmSpec.id, "glm4:9b");
    assert.equal(glmSpec.recommendedHostRamMb, 8192);
    assert.equal(glmSpec.fitsFreeOneGbVmWithSwap, false);

    assert.equal(resolveOpenModelSpec("glm4").id, "glm4:9b");
    assert.equal(resolveOpenModelSpec("glm-4").id, "glm4:9b");
    assert.equal(resolveOpenModelSpec("deepseek-r1").id, "deepseek-r1:7b");
    assert.equal(resolveOpenModelSpec("qwen-coder").id, "qwen2.5-coder:7b");
    assert.equal(resolveOpenModelSpec("phi4").id, "phi4:14b");
    assert.equal(resolveOpenModelSpec("phi4").recommendedHostRamMb, 16384);
    assert.equal(resolveOpenModelSpec("devstral").id, "devstral:24b");
    assert.equal(resolveOpenModelSpec("devstral").recommendedHostRamMb, 32768);

    const hfSpec = resolveOpenModelSpec("hf.co/unsloth/Qwen3-Coder-14B-GGUF:Q4_K_M");
    assert.equal(hfSpec.id, "hf.co/unsloth/qwen3-coder-14b-gguf:q4_k_m");
    assert.equal(hfSpec.parameterBillions, 14);
    assert.equal(hfSpec.recommendedHostRamMb, 16384);
  });

  it("supports always-on / no-schedule mode without firing recurring cron ticks", () => {
    for (const phrase of ["always-on", "always on", "none", "manual", "on-demand", "no-schedule"]) {
      const parsed = parseHumanSchedule(phrase, "America/New_York");
      assert.equal(parsed.onCalendar, "disabled");
      const tick = shouldRunScheduledTick(parsed.onCalendar, new Date("2026-12-21T13:00:00Z"));
      assert.equal(tick.due, false);
      assert.equal(tick.slotKey, "disabled");
    }
  });

  it("configures a standalone GLM VM with no initial data sources, always-on mode, and no alerts", () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-standalone-glm-"));
    try {
      fs.copyFileSync(
        path.join(process.cwd(), "agent.config.env.example"),
        path.join(tmpRepo, "agent.config.env.example"),
      );
      fs.mkdirSync(path.join(tmpRepo, "agent"), { recursive: true });
      fs.writeFileSync(
        path.join(tmpRepo, "agent", "connectors.json"),
        JSON.stringify(
          {
            useSampleSignalsWhenEmpty: true,
            sources: [{ id: "old", type: "http-json" }],
            notifications: [{ id: "slack", type: "slack-webhook" }],
            mcpServers: [{ name: "github" }],
          },
          null,
          2,
        ),
        "utf8",
      );

      // 1. Open-weight GLM-4 9B self-hosted inside the VM via Ollama
      const openVmCfg = configureStandaloneAgentSettings({
        repoDir: tmpRepo,
        agentOrModel: "glm4:9b",
        alwaysOn: true,
        noSources: true,
        noAlerts: true,
      });
      assert.equal(openVmCfg.cli, "ollama");
      assert.equal(openVmCfg.model, "glm4:9b");
      assert.equal(openVmCfg.openModelId, "glm4:9b");
      assert.equal(openVmCfg.onCalendar, "disabled");
      assert.equal(openVmCfg.noSources, true);
      assert.equal(openVmCfg.alertChannel, "none");

      const envMap = parseEnvFileContent(
        fs.readFileSync(path.join(tmpRepo, "agent.config.env"), "utf8"),
      );
      assert.equal(envMap.AGENT_CLI, "ollama");
      assert.equal(envMap.AGENT_MODEL, "glm4:9b");
      assert.equal(envMap.AGENT_SCHEDULE, "always-on");
      assert.equal(envMap.AGENT_SCHEDULE_ONCALENDAR, "disabled");
      assert.equal(envMap.AGENT_ENABLE_QUEUE_POLLER, "false");
      assert.equal(envMap.AGENT_ALERT_CHANNEL, "none");
      assert.equal(envMap.WATCHDOG_ENABLED, "false");
      assert.equal(envMap.UI_ENABLED, "false");

      const connDoc = JSON.parse(
        fs.readFileSync(path.join(tmpRepo, "agent", "connectors.json"), "utf8"),
      ) as {
        useSampleSignalsWhenEmpty: boolean;
        sources: unknown[];
        notifications: unknown[];
        mcpServers: unknown[];
      };
      assert.equal(connDoc.useSampleSignalsWhenEmpty, false);
      assert.deepEqual(connDoc.sources, []);
      assert.deepEqual(connDoc.notifications, []);
      assert.equal(connDoc.mcpServers.length, 1);

      // 2. Deploying glm4:9b on GCP blocks without --allow-paid, and auto-selects e2-standard-2 (8 GB) when --allow-paid is passed
      assert.throws(
        () =>
          runUnifiedCloudDeploy({
            repoDir: tmpRepo,
            cloudRaw: "gcp",
            model: "glm4:9b",
            alwaysOn: true,
            noSources: true,
            noAlerts: true,
            dryRun: true,
          }),
        BillingFailsafeBlockedError,
      );

      const gcpOpenVm = runUnifiedCloudDeploy({
        repoDir: tmpRepo,
        cloudRaw: "gcp",
        model: "glm4:9b",
        allowPaid: true,
        alwaysOn: true,
        noSources: true,
        noAlerts: true,
        dryRun: true,
      });
      assert.equal(gcpOpenVm.status, "dry_run");
      assert.equal(gcpOpenVm.openModelInstalled, "glm4:9b");
      assert.equal(gcpOpenVm.failsafe.configuredRamMb, 8192);
      assert.match(gcpOpenVm.failsafe.tierSummary, /e2-standard-2/);
      assert.equal(gcpOpenVm.scheduleConfigured, "always-on");
      assert.equal(gcpOpenVm.noSources, true);
      assert.equal(gcpOpenVm.noAlerts, true);

      // 3. Z.ai GLM Coding Plan CLI (AGENT_CLI=glm) fits on the $0.00/mo 1 GB GCP Always-Free e2-micro VM
      const gcpGlmCli = runUnifiedCloudDeploy({
        repoDir: tmpRepo,
        cloudRaw: "gcp",
        cli: "glm",
        alwaysOn: true,
        noSources: true,
        noAlerts: true,
        dryRun: true,
      });
      assert.equal(gcpGlmCli.status, "dry_run");
      assert.equal(gcpGlmCli.cliConfigured, "glm");
      assert.equal(gcpGlmCli.failsafe.startsOnFreeInfra, true);
      assert.equal(gcpGlmCli.failsafe.estimatedMonthlyUsd, 0);

      // 4. Arbitrary HuggingFace GGUF or custom Ollama tag works on a standalone VM and right-sizes to 16 GB (e2-standard-4)
      const hfCfg = configureStandaloneAgentSettings({
        repoDir: tmpRepo,
        agentOrModel: "hf.co/unsloth/Qwen3-Coder-14B-GGUF:Q4_K_M",
        alwaysOn: true,
        noSources: true,
        noAlerts: true,
      });
      assert.equal(hfCfg.cli, "ollama");
      assert.equal(hfCfg.recommendedHostRamMb, 16384);

      const gcpHfVm = runUnifiedCloudDeploy({
        repoDir: tmpRepo,
        cloudRaw: "gcp",
        model: "hf.co/unsloth/Qwen3-Coder-14B-GGUF:Q4_K_M",
        allowPaid: true,
        alwaysOn: true,
        noSources: true,
        noAlerts: true,
        dryRun: true,
      });
      assert.equal(gcpHfVm.failsafe.configuredRamMb, 16384);
      assert.match(gcpHfVm.failsafe.tierSummary, /e2-standard-4/);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it("composes any agent harness, self-hosted open-weight brain, and modular VM CLI toolpacks", () => {
    assert.deepEqual(parseVmToolpacks("gh, rg, py, k8s, psql, glab"), [
      "github",
      "devtools",
      "python",
      "kubernetes",
      "database",
      "gitlab",
    ]);
    assert.deepEqual(parseVmToolpacks("none"), []);
    assert.throws(() => parseVmToolpacks("made-up-toolpack"), /Unknown VM toolpack/);

    const tmpRepo2 = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-composable-vm2-"));
    try {
      fs.copyFileSync(
        path.join(process.cwd(), "agent.config.env.example"),
        path.join(tmpRepo2, "agent.config.env.example"),
      );

      const cfg = configureStandaloneAgentSettings({
        repoDir: tmpRepo2,
        harness: "opencode",
        model: "qwen2.5-coder:7b",
        toolpacks: "gh,devtools",
        alwaysOn: true,
        noSources: true,
        noAlerts: true,
      });
      assert.equal(cfg.cli, "opencode");
      assert.equal(cfg.model, "ollama/qwen2.5-coder:7b");
      assert.equal(cfg.openModelId, "qwen2.5-coder:7b");
      assert.equal(cfg.recommendedHostRamMb, 8192);
      assert.deepEqual(cfg.toolpacks, ["github", "devtools"]);

      const envMap = parseEnvFileContent(
        fs.readFileSync(path.join(tmpRepo2, "agent.config.env"), "utf8"),
      );
      assert.equal(envMap.AGENT_CLI, "opencode");
      assert.equal(envMap.AGENT_MODEL, "ollama/qwen2.5-coder:7b");
      assert.equal(envMap.AGENT_OPEN_MODEL, "qwen2.5-coder:7b");
      assert.equal(envMap.OLLAMA_HOST, "http://127.0.0.1:11434");
      assert.equal(envMap.AGENT_VM_TOOLPACKS, "github,devtools");

      assert.throws(
        () =>
          runUnifiedCloudDeploy({
            repoDir: tmpRepo2,
            cloudRaw: "gcp",
            harness: "opencode",
            model: "qwen2.5-coder:7b",
            toolpacks: "github,devtools",
            alwaysOn: true,
            noSources: true,
            noAlerts: true,
            dryRun: true,
          }),
        BillingFailsafeBlockedError,
      );

      const gcpPlan = runUnifiedCloudDeploy({
        repoDir: tmpRepo2,
        cloudRaw: "gcp",
        harness: "opencode",
        model: "qwen2.5-coder:7b",
        toolpacks: "github,devtools",
        allowPaid: true,
        alwaysOn: true,
        noSources: true,
        noAlerts: true,
        dryRun: true,
      });
      assert.equal(gcpPlan.cliConfigured, "opencode");
      assert.equal(gcpPlan.openModelInstalled, "qwen2.5-coder:7b");
      assert.deepEqual(gcpPlan.toolpacksConfigured, ["github", "devtools"]);
      assert.equal(gcpPlan.failsafe.configuredRamMb, 8192);
      assert.match(gcpPlan.failsafe.tierSummary, /e2-standard-2/);

      // Hosted subscription model IDs on Claude stay on the $0.00/mo 1 GB GCP VM even with --tools github
      const hostedClaudePlan = runUnifiedCloudDeploy({
        repoDir: tmpRepo2,
        cloudRaw: "gcp",
        harness: "claude",
        model: "claude-sonnet-4-6",
        toolpacks: "github",
        alwaysOn: true,
        noSources: true,
        noAlerts: true,
        dryRun: true,
      });
      assert.equal(hostedClaudePlan.cliConfigured, "claude");
      assert.equal(hostedClaudePlan.openModelInstalled, undefined);
      assert.deepEqual(hostedClaudePlan.toolpacksConfigured, ["github"]);
      assert.equal(hostedClaudePlan.failsafe.startsOnFreeInfra, true);
      assert.equal(hostedClaudePlan.failsafe.estimatedMonthlyUsd, 0);
    } finally {
      fs.rmSync(tmpRepo2, { recursive: true, force: true });
    }

    // Verify loopback open-model harness environment wiring & secret stripping
    const claudeLocal = resolveHarnessOpenModelEnv("claude", undefined, "ollama:glm4:9b", {
      ANTHROPIC_API_KEY: "sk-ant-should-be-stripped",
      OPENAI_API_KEY: "sk-proj-should-be-stripped",
      GITHUB_TOKEN: "ghp_example_token",
      OLLAMA_HOST: "http://127.0.0.1:11434",
    });
    assert.equal(claudeLocal.isLocalOpenBrain, true);
    assert.equal(claudeLocal.effectiveModel, "glm4:9b");
    assert.equal(claudeLocal.env.ANTHROPIC_API_KEY, undefined);
    assert.equal(claudeLocal.env.OPENAI_API_KEY, undefined);
    assert.equal(claudeLocal.env.ANTHROPIC_BASE_URL, "http://127.0.0.1:11434");
    assert.equal(claudeLocal.env.ANTHROPIC_AUTH_TOKEN, "ollama");
    assert.equal(claudeLocal.env.GH_TOKEN, "ghp_example_token");

    const hermesLocal = resolveHarnessOpenModelEnv("hermes", undefined, undefined, {
      AGENT_OPEN_MODEL: "qwen2.5-coder:7b",
      OLLAMA_HOST: "http://127.0.0.1:11434",
    });
    assert.equal(hermesLocal.isLocalOpenBrain, true);
    assert.equal(hermesLocal.effectiveModel, "qwen2.5-coder:7b");
    assert.equal(hermesLocal.env.OPENAI_BASE_URL, "http://127.0.0.1:11434/v1");
    assert.equal(hermesLocal.env.OPENAI_API_KEY, "ollama");

    // Non-loopback OLLAMA_HOST must never auto-inject local brain credentials
    const remoteRejected = resolveHarnessOpenModelEnv("claude", undefined, undefined, {
      AGENT_OPEN_MODEL: "glm4:9b",
      OLLAMA_HOST: "https://remote.example.com",
    });
    assert.equal(remoteRejected.isLocalOpenBrain, false);
    assert.equal(remoteRejected.env.ANTHROPIC_BASE_URL, undefined);

    // Verify first-boot extraction order in deploy/setup-runner-vm.sh
    const setupScript = fs.readFileSync(
      path.join(process.cwd(), "deploy", "setup-runner-vm.sh"),
      "utf8",
    );
    const extractIdx = setupScript.indexOf('docker cp "${CID}:/app/."');
    const capInstallIdx = setupScript.indexOf("install-vm-capabilities.sh");
    assert.ok(extractIdx > 0 && capInstallIdx > extractIdx, "setup-runner-vm.sh must extract /app before running install-vm-capabilities.sh");
    assert.ok(
      fs.existsSync(path.join(process.cwd(), "deploy", "install-vm-capabilities.sh")),
      "deploy/install-vm-capabilities.sh must exist",
    );
  });

  it("generates formatted VM Handoff Summary Cards, MCP Desktop App responses, and Windows compatibility shims", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-handoff-win-"));
    try {
      fs.copyFileSync(
        path.join(process.cwd(), "agent.config.env.example"),
        path.join(tmpRepo, "agent.config.env"),
      );
      fs.appendFileSync(
        path.join(tmpRepo, "agent.config.env"),
        [
          'AGENT_SLUG="pr-guard"',
          'GCP_PROJECT_ID="acme-prod-44"',
          'GCP_PROJECT_NUMBER="482910384712"',
          'GCP_REGION="us-east1"',
          'GCP_ZONE="us-east1-b"',
        ].join("\n") + "\n",
        "utf8",
      );

      configureStandaloneAgentSettings({
        repoDir: tmpRepo,
        harness: "claude",
        toolpacks: "github,devtools",
        project: "casper-428915",
        alwaysOn: true,
        noSources: true,
        noAlerts: true,
        strictFree: true,
      });

      const cfgAfterSet = parseEnvFileContent(
        fs.readFileSync(path.join(tmpRepo, "agent.config.env"), "utf8"),
      );
      assert.equal(cfgAfterSet.GCP_PROJECT_ID, "casper-428915");
      assert.equal(cfgAfterSet.WATCHDOG_ENABLED, "false");
      assert.equal(cfgAfterSet.UI_ENABLED, "false");
      assert.equal(cfgAfterSet.AGENT_BILLING_FAILSAFE, "strict-free");

      const handoff = buildVmHandoffSummary({
        repoDir: tmpRepo,
        targetRepoOverride: "acme/checkout-service",
        skipLiveCloudLookup: true,
      });
      assert.equal(handoff.vmName, "pr-guard-runner");
      assert.equal(handoff.projectId, "casper-428915");
      assert.equal(handoff.projectNumber, "482910384712");
      assert.equal(handoff.zone, "us-east1-b");
      assert.equal(handoff.osUser, "agent");
      assert.equal(handoff.authSecretIdentifier, "pr-guard-claude-oauth-token");
      assert.ok(handoff.installedBinaries.includes("claude"));
      assert.ok(handoff.installedBinaries.includes("gh"));
      assert.ok(handoff.installedBinaries.includes("rg"));
      assert.match(handoff.formattedCard, /LIFTOFF VM HANDOFF SUMMARY \(pr-guard\)/);
      assert.match(
        handoff.copyPasteAgentPrompt,
        /standalone GCE VM \(pr-guard-runner in GCP project casper-428915, project number 482910384712, zone us-east1-b\)/,
      );
      assert.match(handoff.copyPasteAgentPrompt, /pr-guard-claude-oauth-token/);
      assert.match(handoff.copyPasteAgentPrompt, /acme\/checkout-service/);

      const saved = persistVmHandoffArtifacts(tmpRepo, handoff);
      assert.ok(fs.existsSync(saved.jsonPath));
      assert.ok(fs.existsSync(saved.markdownPath));

      // Verify MCP tools for Codex Desktop App & Claude Code Desktop App
      assert.ok(LIFTOFF_MCP_TOOLS.some((t) => t.name === "liftoff_vm_handoff"));
      const mcpHandoffRes = await executeLiftoffMcpTool(
        "liftoff_vm_handoff",
        { target_repo: "acme/checkout-service", save: true },
        { cwd: tmpRepo },
      );
      const parsedMcpHandoff = JSON.parse(mcpHandoffRes.content[0]!.text) as {
        handoff: { vmName: string; copyPasteAgentPrompt: string };
        instructionForAssistant: string;
      };
      assert.equal(parsedMcpHandoff.handoff.vmName, "pr-guard-runner");
      assert.match(parsedMcpHandoff.instructionForAssistant, /verbatim/);

      const mcpDeployDry = await executeLiftoffMcpTool(
        "liftoff_deploy_cloud",
        {
          cloud: "gcp",
          harness: "claude",
          tools: "github",
          always_on: true,
          no_sources: true,
          no_alerts: true,
          dry_run: true,
        },
        { cwd: tmpRepo },
      );
      const parsedDeployDry = JSON.parse(mcpDeployDry.content[0]!.text) as {
        handoff: { vmName: string; formattedCard: string };
        instructionForAssistant: string;
      };
      assert.equal(parsedDeployDry.handoff.vmName, "pr-guard-runner");
      assert.match(parsedDeployDry.handoff.formattedCard, /LIFTOFF VM HANDOFF SUMMARY/);
      assert.match(parsedDeployDry.instructionForAssistant, /DESKTOP & CLI AGENTS/);

      // Verify Windows (.cmd wrapper & Git Bash resolution)
      const winCmdSpec = resolveCrossPlatformSpawnSpec("claude.cmd", ["-p", "review diff"], {
        platform: "win32",
        env: { ComSpec: "C:\\Windows\\System32\\cmd.exe", PATH: "C:\\Tools" },
      });
      assert.equal(winCmdSpec.command, "C:\\Windows\\System32\\cmd.exe");
      assert.deepEqual(winCmdSpec.args.slice(0, 3), ["/d", "/s", "/c"]);
      assert.equal(winCmdSpec.windowsVerbatimArguments, true);
      assert.match(winCmdSpec.args[3]!, /claude\.cmd -p "review diff"/);

      const winExeSpec = resolveCrossPlatformSpawnSpec("C:\\Tools\\aws.exe", ["sts", "get-caller-identity"], {
        platform: "win32",
        env: { PATH: "C:\\Tools" },
      });
      assert.equal(winExeSpec.command, "C:\\Tools\\aws.exe");
      assert.deepEqual(winExeSpec.args, ["sts", "get-caller-identity"]);

      const winGitBash = resolveCrossPlatformBash({
        platform: "win32",
        env: { ProgramFiles: "C:\\Program Files" },
        probeFileExists: (p) => p === "C:\\Program Files\\Git\\bin\\bash.exe",
      });
      assert.equal(winGitBash.available, true);
      assert.equal(winGitBash.flavor, "git-bash");
      assert.equal(winGitBash.bashBinary, "C:\\Program Files\\Git\\bin\\bash.exe");

      const winMissingBash = resolveCrossPlatformBash({
        platform: "win32",
        env: { ProgramFiles: "C:\\Program Files" },
        probeFileExists: () => false,
      });
      assert.equal(winMissingBash.available, false);
      assert.match(winMissingBash.installHint, /winget install --id Git\.Git/);
      assert.ok(fs.existsSync(path.join(process.cwd(), "website", "public", "install.ps1")));
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});
