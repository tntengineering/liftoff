import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { parseEnvFileContent } from "../src/config.ts";
import { resolveHarnessOpenModelEnv } from "../src/cli-runner/executor.ts";
import {
  BillingFailsafeBlockedError,
  configureStandaloneAgentSettings,
  runUnifiedCloudDeploy,
} from "../src/onboarding/deployer.ts";
import { resolveOpenModelSpec } from "../src/onboarding/open-models.ts";
import { parseHumanSchedule, shouldRunScheduledTick } from "../src/onboarding/schedule.ts";
import { parseVmToolpacks } from "../src/onboarding/vm-capabilities.ts";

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
});
