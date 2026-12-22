import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { z } from "zod";
import { runAgentPipeline } from "../src/agent/pipeline.ts";
import {
  addTeamRole,
  getActiveImplementers,
  loadTeamSpec,
  removeTeamRole,
  setTeamRolePaused,
} from "../src/agent/team.ts";
import { loadConfig } from "../src/config.ts";
import { estimateAgentInfraCost } from "../src/onboarding/cost.ts";
import {
  addFleetAgent,
  listFleetAgents,
  registerAgentDirectory,
  removeFleetAgent,
  setAgentPausedState,
} from "../src/onboarding/fleet.ts";
import { startUiServer } from "../src/server/serve.ts";

describe("Cross-platform infra cost engine & multi-agent fleet lifecycle", () => {
  it("calculates accurate infra costs across GCP, DigitalOcean, Hetzner, Cloudflare, paused VMs, and custom overrides", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-cost-platforms-"));
    const fixedDate = new Date("2026-12-15T12:00:00Z"); // Mid-month (day 15/31)

    try {
      fs.writeFileSync(path.join(tmpDir, "agent.config.env"), 'AGENT_SLUG="demo"\n', "utf8");

      const gcpFree = estimateAgentInfraCost(tmpDir, {
        now: fixedDate,
        envOverrides: {
          DEPLOY_TARGET: "gcp",
          GCP_PROJECT_ID: "acme-prod-123",
          GCP_REGION: "us-east1",
          GCE_MACHINE_TYPE: "e2-micro",
          GCE_DISK_SIZE_GB: "20",
        },
      });
      assert.equal(gcpFree.platform, "gcp");
      assert.equal(gcpFree.standaloneMonthlyUsd, 3.65);
      assert.ok(gcpFree.listPriceMonthlyUsd > 6.5);
      assert.equal(gcpFree.apiKeyBillingAllowed, false);

      const gcpPaid = estimateAgentInfraCost(tmpDir, {
        now: fixedDate,
        envOverrides: {
          DEPLOY_TARGET: "gcp",
          GCP_PROJECT_ID: "acme-eu-123",
          GCP_REGION: "europe-west1",
          GCE_MACHINE_TYPE: "e2-medium",
          GCE_DISK_SIZE_GB: "20",
        },
      });
      assert.equal(gcpPaid.standaloneMonthlyUsd, 28.91);

      const gcpPaused = estimateAgentInfraCost(tmpDir, {
        now: fixedDate,
        envOverrides: {
          DEPLOY_TARGET: "gcp",
          GCP_PROJECT_ID: "acme-eu-123",
          GCP_REGION: "europe-west1",
          GCE_MACHINE_TYPE: "e2-medium",
          GCE_DISK_SIZE_GB: "20",
          AGENT_PAUSED: "true",
        },
      });
      assert.equal(gcpPaused.standaloneMonthlyUsd, gcpPaid.standaloneMonthlyUsd);

      // 3. DigitalOcean 1 GB Droplet & Hetzner Cloud & Cloudflare Free Tier & Custom Invoice Override
      const doCost = estimateAgentInfraCost(tmpDir, {
        now: fixedDate,
        envOverrides: {
          DEPLOY_TARGET: "ssh",
          DEPLOY_SSH_HOST: "root@203.0.113.10",
          VPS_PROVIDER: "digitalocean",
          VPS_RAM_MB: "1024",
        },
      });
      assert.equal(doCost.platform, "digitalocean");
      assert.equal(doCost.standaloneMonthlyUsd, 6.0);

      const hetznerCost = estimateAgentInfraCost(tmpDir, {
        now: fixedDate,
        envOverrides: {
          DEPLOY_TARGET: "ssh",
          DEPLOY_SSH_HOST: "root@198.51.100.22",
          VPS_PROVIDER: "hetzner",
        },
      });
      assert.equal(hetznerCost.platform, "hetzner");
      assert.equal(hetznerCost.standaloneMonthlyUsd, 4.5);

      const cfCost = estimateAgentInfraCost(tmpDir, {
        now: fixedDate,
        envOverrides: {
          DEPLOY_TARGET: "cloudflare",
        },
      });
      assert.equal(cfCost.platform, "cloudflare");
      assert.equal(cfCost.standaloneMonthlyUsd, 5);
      const storageOnly = estimateAgentInfraCost(tmpDir, {
        envOverrides: { STORAGE_BACKEND: "s3", S3_ENDPOINT: "https://example.r2.cloudflarestorage.com" },
      });
      assert.equal(storageOnly.standaloneMonthlyUsd, 0);

      const customOverride = estimateAgentInfraCost(tmpDir, {
        now: fixedDate,
        envOverrides: {
          DEPLOY_TARGET: "ssh",
          DEPLOY_SSH_HOST: "ubuntu@10.0.0.5",
          INFRA_MONTHLY_COST_USD: "3.75",
        },
      });
      assert.equal(customOverride.standaloneMonthlyUsd, 3.75);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("manages fleet add/pause/resume/remove, deduplicates shared server cost, and manages team sub-agent roles", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-fleet-home-"));
    const prevReg = process.env.LIFTOFF_REGISTRY_PATH;
    const prevHome = process.env.LIFTOFF_HOME_DIR;
    process.env.LIFTOFF_REGISTRY_PATH = path.join(tmpHome, ".liftoff", "agents.json");
    process.env.LIFTOFF_HOME_DIR = tmpHome;
    try {
      // 1. Add primary agent on a $6/mo DigitalOcean Droplet
      const primary = addFleetAgent({
        name: "Morning Triage",
        cli: "mock",
        schedule: "Weekdays at 8:00am",
        homeDir: tmpHome,
      });
      fs.appendFileSync(
        path.join(primary.destDir, "agent.config.env"),
        '\nDEPLOY_TARGET="ssh"\nDEPLOY_SSH_HOST="root@203.0.113.77"\nVPS_PROVIDER="digitalocean"\n',
        "utf8",
      );
      registerAgentDirectory(primary.destDir, tmpHome);

      // 2. Add two more agents sharing the SAME server (--share-host) -> $0.00/mo extra infra!
      const second = addFleetAgent({
        name: "Churn Radar",
        cli: "mock",
        schedule: "Every hour",
        shareHostFromDir: primary.destDir,
        homeDir: tmpHome,
      });
      const third = addFleetAgent({
        name: "Competitor Watch",
        cli: "mock",
        schedule: "Mondays at 9:00am",
        shareHostFromDir: primary.destDir,
        homeDir: tmpHome,
      });
      assert.ok(second.sharedHostSummary?.includes("root@203.0.113.77"));
      assert.ok(third.sharedHostSummary?.includes("$0.00/mo extra"));

      const fleet = listFleetAgents({ homeDir: tmpHome, includeCwd: false });
      assert.equal(fleet.agents.length, 3);
      // 3 agents on one $6/mo DigitalOcean server => $6.00/mo total (NOT $18.00/mo!), $2.00/mo effective share each
      assert.equal(fleet.costReport.totalMonthlyUsd, 6.0);
      for (const ag of fleet.agents) {
        assert.equal(ag.coHostedAgentsCount, 3);
        assert.equal(ag.effectiveMonthlyUsd, 2.0);
      }

      // 3. Pause Churn Radar -> pipeline skips scheduled runs cleanly unless --force is passed
      const pauseRes = setAgentPausedState("churn-radar", true, {
        homeDir: tmpHome,
        applyCloud: false,
      });
      assert.equal(pauseRes.paused, true);

      const pausedConfig = loadConfig({
        AGENT_REPO_DIR: second.destDir,
        AGENT_DATA_DIR: path.join(second.destDir, ".agent-data"),
        AGENT_CLI: "mock",
        AGENT_PAUSED: "true",
        STORAGE_BACKEND: "local",
      });
      const skippedRun = await runAgentPipeline({ config: pausedConfig, runId: "20261217T150000Z" });
      assert.equal(skippedRun.status, "paused");
      assert.equal(skippedRun.itemsTotal, 0);

      const forcedRun = await runAgentPipeline({
        config: pausedConfig,
        force: true,
        runId: "20261217T150500Z",
      });
      assert.equal(forcedRun.status, "completed");

      // Resume & remove third agent
      const resumeRes = setAgentPausedState("churn-radar", false, {
        homeDir: tmpHome,
        applyCloud: false,
      });
      assert.equal(resumeRes.paused, false);

      const rmRes = removeFleetAgent("competitor-watch", {
        homeDir: tmpHome,
        decommissionCloud: false,
        purgeLocal: true,
      });
      assert.equal(rmRes.localDeleted, true);
      assert.ok(!fs.existsSync(third.destDir));
      assert.equal(listFleetAgents({ homeDir: tmpHome, includeCwd: false }).agents.length, 2);

      // 4. Specialist sub-agent role lifecycle (add-role, pause-role, resume-role, remove-role)
      const addedRole = addTeamRole(primary.destDir, {
        roleName: "security-auditor",
        cli: "codex",
        sandbox: "read-only",
        instructions: "Audit authentication boundaries and secret hygiene.",
      });
      assert.equal(addedRole.roleName, "security-auditor");
      assert.ok(fs.existsSync(addedRole.instructionsFilePath));
      assert.ok("security-auditor" in getActiveImplementers(loadTeamSpec(primary.destDir)));

      setTeamRolePaused(primary.destDir, "security-auditor", true);
      assert.ok(!("security-auditor" in getActiveImplementers(loadTeamSpec(primary.destDir))));

      setTeamRolePaused(primary.destDir, "security-auditor", false);
      assert.ok("security-auditor" in getActiveImplementers(loadTeamSpec(primary.destDir)));

      removeTeamRole(primary.destDir, "security-auditor");
      assert.ok(!("security-auditor" in loadTeamSpec(primary.destDir).implementers));

      // 5. Verify UI server /api/cost route & pause toggle
      const uiConfig = loadConfig({
        AGENT_REPO_DIR: primary.destDir,
        AGENT_DATA_DIR: path.join(primary.destDir, ".agent-data"),
        AGENT_CLI: "mock",
        AGENT_PAUSED: "false",
        DEPLOY_TARGET: "ssh",
        DEPLOY_SSH_HOST: "root@203.0.113.77",
        VPS_PROVIDER: "digitalocean",
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "auto",
        UI_LOCAL_DEV_EMAIL: "admin@localhost",
        UI_ADMIN_EMAILS: "admin@localhost",
      });
      const ui = await startUiServer({ config: uiConfig, port: 0, host: "127.0.0.1" });
      try {
        const baseUrl = `http://127.0.0.1:${ui.port}`;
        const costResp = await fetch(`${baseUrl}/api/cost`);
        assert.equal(costResp.status, 200);
        const costPayload = z.object({
          agent: z.object({ platform: z.string(), standaloneMonthlyUsd: z.number() }),
        }).parse(await costResp.json());
        assert.equal(costPayload.agent.platform, "digitalocean");
        assert.equal(costPayload.agent.standaloneMonthlyUsd, 6.0);

        const overviewHtml = await (await fetch(`${baseUrl}/`)).text();
        assert.ok(overviewHtml.includes("Estimated hosting $6.00/mo"));
        assert.ok(overviewHtml.includes("Model fees and additional usage excluded"));
        assert.ok(overviewHtml.includes("Agents &amp; Cost"));

        // Non-technical visual Agents & Cost page (GET /agents + POST /agents/action)
        const agentsPageHtml = await (await fetch(`${baseUrl}/agents`)).text();
        assert.ok(agentsPageHtml.includes("Your Autonomous Agents"));
        assert.ok(agentsPageHtml.includes("+ Add Another Autonomous Agent"));
        assert.ok(agentsPageHtml.includes("Shared server (2 agents)"));

        const createViaBrowserResp = await fetch(`${baseUrl}/agents/action`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            action: "add",
            agent_name: "Support Watchdog",
            cli: "claude",
            schedule: "Every hour",
            share_host: "true",
          }).toString(),
          redirect: "manual",
        });
        assert.equal(createViaBrowserResp.status, 303);

        const updatedAgentsHtml = await (await fetch(`${baseUrl}/agents`)).text();
        assert.ok(updatedAgentsHtml.includes("Support Watchdog"));
        assert.ok(updatedAgentsHtml.includes("Shared server (3 agents)"));

        const pauseApiResp = await fetch(`${baseUrl}/pause`, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Accept: "application/json",
          },
          body: "paused=true",
        });
        assert.equal(pauseApiResp.status, 200);
        const pauseJson = z.object({ paused: z.boolean() }).parse(await pauseApiResp.json());
        assert.equal(pauseJson.paused, true);
      } finally {
        await ui.close();
      }
    } finally {
      if (prevReg === undefined) {
        delete process.env.LIFTOFF_REGISTRY_PATH;
      } else {
        process.env.LIFTOFF_REGISTRY_PATH = prevReg;
      }
      if (prevHome === undefined) {
        delete process.env.LIFTOFF_HOME_DIR;
      } else {
        process.env.LIFTOFF_HOME_DIR = prevHome;
      }
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });
});
