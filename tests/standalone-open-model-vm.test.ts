import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { parseEnvFileContent } from "../src/config.ts";
import {
  BillingFailsafeBlockedError,
  configureStandaloneAgentSettings,
  runUnifiedCloudDeploy,
} from "../src/onboarding/deployer.ts";
import { resolveOpenModelSpec } from "../src/onboarding/open-models.ts";
import { parseHumanSchedule, shouldRunScheduledTick } from "../src/onboarding/schedule.ts";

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
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});
