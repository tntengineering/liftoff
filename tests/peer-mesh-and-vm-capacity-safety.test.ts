import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { saveConnectorsConfig } from "../src/agent/connectors.ts";
import { dispatchToPeerAgent, upsertPeerAgent } from "../src/agent/peer-mesh.ts";
import { runAgentPipeline } from "../src/agent/pipeline.ts";
import { loadConfig } from "../src/config.ts";
import { estimateAgentInfraCost, estimateFleetInfraCost } from "../src/onboarding/cost.ts";
import { startUiServer } from "../src/server/serve.ts";

describe("Cross-VM / Cross-Cloud Peer Mesh + VM Resource Safety & Upgrade Price-Delta Advisor", () => {
  it("pulls state and dispatches live handoffs between agents on different platforms (DigitalOcean <-> Render)", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-cross-cloud-mesh-"));
    const doDir = path.join(tmpRoot, "do-gtm-agent");
    const renderDir = path.join(tmpRoot, "render-renewal-agent");

    const prevMeshSecret = process.env.AGENT_MESH_SECRET;
    const meshSecret = "mesh_secret_cross_cloud_test_789";
    process.env.AGENT_MESH_SECRET = meshSecret;

    try {
      // 1. Setup Agent A (simulating DigitalOcean Droplet) with an initial evaluated signal
      fs.mkdirSync(path.join(doDir, "agent", "workspace"), { recursive: true });
      fs.writeFileSync(path.join(doDir, "agent", "RUBRIC.md"), "# DO GTM Rubric\n", "utf8");
      fs.writeFileSync(
        path.join(doDir, "agent", "sample-signals.json"),
        JSON.stringify([
          {
            id: "do-vip-1",
            title: "Urgent Series B Expansion Signal",
            source: "clay",
            status: "open",
            updatedAt: "2026-12-17T22:00:00Z",
            evidence: [
              {
                id: "ev-do-1",
                timestamp: "2026-12-17T22:00:00Z",
                author: "clay",
                text: "Urgent VP Engineering expansion signal on DigitalOcean peer.",
              },
            ],
          },
        ]),
        "utf8",
      );

      const doConfig = loadConfig({
        AGENT_SLUG: "do-gtm",
        AGENT_NAME: "DigitalOcean GTM Agent",
        AGENT_CLI: "mock",
        AGENT_MODE: "pipeline",
        AGENT_REPO_DIR: doDir,
        AGENT_SIGNALS_FILE: "agent/sample-signals.json",
        AGENT_DATA_DIR: path.join(doDir, ".agent-data"),
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "token",
        UI_AUTH_TOKEN: "do-browser-token",
      });

      const doRun = await runAgentPipeline({ config: doConfig, runId: "20261217T220500Z" });
      assert.equal(doRun.status, "completed");
      assert.equal(doRun.itemsTotal, 1);

      // 2. Setup Agent B (simulating Render service)
      fs.mkdirSync(path.join(renderDir, "agent", "workspace"), { recursive: true });
      fs.writeFileSync(path.join(renderDir, "agent", "RUBRIC.md"), "# Render Renewal Rubric\n", "utf8");

      const renderConfig = loadConfig({
        AGENT_SLUG: "render-renewals",
        AGENT_NAME: "Render Renewals Agent",
        AGENT_CLI: "mock",
        AGENT_MODE: "pipeline",
        AGENT_REPO_DIR: renderDir,
        AGENT_DATA_DIR: path.join(renderDir, ".agent-data"),
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "token",
        UI_AUTH_TOKEN: "render-browser-token",
      });

      const doServer = await startUiServer({ config: doConfig, port: 0, host: "127.0.0.1" });
      const renderServer = await startUiServer({ config: renderConfig, port: 0, host: "127.0.0.1" });
      const doUrl = `http://127.0.0.1:${doServer.port}`;
      const renderUrl = `http://127.0.0.1:${renderServer.port}`;

      try {
        // Unauthenticated mesh call must be rejected with 401
        const unauthResp = await fetch(`${doUrl}/api/mesh/state`);
        assert.equal(unauthResp.status, 401);

        // Link DigitalOcean peer into Render agent
        const peer = upsertPeerAgent(renderDir, {
          slug: "do-gtm",
          name: "DigitalOcean GTM Agent",
          url: doUrl,
          platform: "digitalocean",
        });
        saveConnectorsConfig(renderDir, {
          useSampleSignalsWhenEmpty: false,
          sources: [{ id: "peer-do-gtm", type: "agent-peer", peerUrl: peer.url }],
          notifications: [],
        });

        // Push a live cross-VM handoff from DigitalOcean Agent -> Render Agent
        const dispatchAck = await dispatchToPeerAgent({
          fromSlug: "do-gtm",
          peerUrl: renderUrl,
          secret: meshSecret,
          subject: "Immediate Account Handoff from DigitalOcean",
          summary: "Urgent cross-platform escalation requiring immediate CSM follow-up.",
          triggerImmediateRun: true,
        });
        assert.equal(dispatchAck.accepted, true);
        assert.equal(dispatchAck.triggeredRun, true);

        // Run Render Agent pipeline: it pulls DigitalOcean's /api/mesh/state AND reads the dispatched mesh message!
        const renderRun = await runAgentPipeline({
          config: renderConfig,
          runId: "20261217T221000Z",
        });
        assert.equal(renderRun.status, "completed");
        assert.equal(renderRun.itemsTotal, 2);
      } finally {
        await doServer.close();
        await renderServer.close();
      }
    } finally {
      if (prevMeshSecret === undefined) delete process.env.AGENT_MESH_SECRET;
      else process.env.AGENT_MESH_SECRET = prevMeshSecret;
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("warns when VM RAM headroom is exceeded and calculates exact monthly upgrade price deltas across clouds", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-capacity-safety-"));
    try {
      // 1. Single lightweight agent on 1 GB DigitalOcean Droplet ($6/mo) -> healthy
      const singleDoDir = path.join(tmpRoot, "do-1");
      fs.mkdirSync(singleDoDir, { recursive: true });
      fs.writeFileSync(
        path.join(singleDoDir, "agent.config.env"),
        [
          'AGENT_SLUG="do-1"',
          'AGENT_NAME="DO Agent 1"',
          'AGENT_CLI="claude"',
          'AGENT_MODE="hybrid"',
          'DEPLOY_TARGET="ssh"',
          'DEPLOY_SSH_HOST="root@203.0.113.10"',
          'HOST_PROVIDER="digitalocean"',
          'DO_DROPLET_SIZE="s-1vcpu-1gb"',
        ].join("\n"),
        "utf8",
      );
      const healthyReport = estimateAgentInfraCost(singleDoDir);
      assert.equal(healthyReport.capacity.status, "healthy");
      assert.equal(healthyReport.capacity.recommendedUpgrade, undefined);

      // 2. Five co-hosted active agents sharing that same 1 GB DigitalOcean Droplet -> upgrade_recommended (+$6.00/mo delta to 2 GB $12/mo)
      const sharedDirs = [singleDoDir];
      for (let i = 2; i <= 5; i++) {
        const d = path.join(tmpRoot, `do-${i}`);
        fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(
          path.join(d, "agent.config.env"),
          [
            `AGENT_SLUG="do-${i}"`,
            `AGENT_NAME="DO Agent ${i}"`,
            'AGENT_CLI="claude"',
            'AGENT_MODE="hybrid"',
            'DEPLOY_TARGET="ssh"',
            'DEPLOY_SSH_HOST="root@203.0.113.10"',
            'HOST_PROVIDER="digitalocean"',
            'DO_DROPLET_SIZE="s-1vcpu-1gb"',
          ].join("\n"),
          "utf8",
        );
        sharedDirs.push(d);
      }
      const overloadedFleet = estimateFleetInfraCost(sharedDirs);
      assert.equal(overloadedFleet.hostCapacityAssessments.length, 1);
      const doCap = overloadedFleet.hostCapacityAssessments[0]!;
      assert.equal(doCap.status, "upgrade_recommended");
      assert.ok(doCap.recommendedUpgrade);
      assert.equal(doCap.recommendedUpgrade!.nextTierId, "s-1vcpu-2gb");
      assert.equal(doCap.recommendedUpgrade!.currentMonthlyUsd, 6);
      assert.equal(doCap.recommendedUpgrade!.nextMonthlyUsd, 12);
      assert.equal(doCap.recommendedUpgrade!.monthlyDeltaUsd, 6);

      // 3. Multi-agent team mode on Render Starter (512 MB, $7/mo) -> recommends Render Standard (2 GB, $25/mo, +$18.00/mo delta)
      const renderDir = path.join(tmpRoot, "render-team");
      fs.mkdirSync(renderDir, { recursive: true });
      fs.writeFileSync(
        path.join(renderDir, "agent.config.env"),
        [
          'AGENT_SLUG="render-team"',
          'AGENT_CLI="codex"',
          'AGENT_MODE="team"',
          'HOST_PROVIDER="render"',
          'RENDER_PLAN="starter"',
        ].join("\n"),
        "utf8",
      );
      const renderCost = estimateAgentInfraCost(renderDir);
      assert.equal(renderCost.capacity.status, "upgrade_recommended");
      assert.equal(renderCost.capacity.recommendedUpgrade?.nextTierId, "standard");
      assert.equal(renderCost.capacity.recommendedUpgrade?.monthlyDeltaUsd, 18);

      // 4. Local Ollama open-source model on GCP Always-Free e2-micro (1 GB, $0/mo) -> recommends e2-standard-2 (8 GB, $48.92/mo)
      const gcpOllamaDir = path.join(tmpRoot, "gcp-ollama");
      fs.mkdirSync(gcpOllamaDir, { recursive: true });
      fs.writeFileSync(
        path.join(gcpOllamaDir, "agent.config.env"),
        [
          'AGENT_SLUG="gcp-ollama"',
          'AGENT_CLI="ollama"',
          'GCP_PROJECT_ID="demo-proj"',
          'GCP_REGION="us-east1"',
          'GCE_MACHINE_TYPE="e2-micro"',
          'UI_ENABLED="false"',
        ].join("\n"),
        "utf8",
      );
      const gcpOllamaCost = estimateAgentInfraCost(gcpOllamaDir);
      assert.equal(gcpOllamaCost.capacity.status, "upgrade_recommended");
      assert.equal(gcpOllamaCost.capacity.recommendedUpgrade?.nextTierId, "e2-standard-2");
      assert.equal(gcpOllamaCost.capacity.recommendedUpgrade?.monthlyDeltaUsd, 48.92);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
