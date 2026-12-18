import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadConnectorsConfig } from "../src/agent/connectors.ts";
import { loadConfig } from "../src/config.ts";
import { replicateArtifactToCloudAgent } from "../src/onboarding/artifact-replicator.ts";
import { startUiServer } from "../src/server/serve.ts";

describe("URL-first Artifact & prototype replication + 1-command bootstrap installer", () => {
  it("replicates a public Artifact URL into live UI + RUBRIC.md + connectors, and stops cleanly on auth/challenge gates", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-url-replicator-"));

    const mockOrigin = http.createServer((req, res) => {
      if (req.url === "/retention-desk.jsx") {
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(`import React, { useState } from "react";
export default function ClientRetentionArtifact() {
  const [deals] = useState([
    { id: "d-1", status: "at-risk", dealstage: "renewal", note: "Sync from HubSpot & post urgent alerts to Slack" }
  ]);
  return <div><h1>Client Retention Desk</h1><span>{deals.length}</span></div>;
}`);
        return;
      }
      if (req.url === "/private-artifact") {
        res.writeHead(401, { "Content-Type": "text/html; charset=utf-8" });
        res.end("<html><body>Sign in required</body></html>");
        return;
      }
      if (req.url === "/gated-artifact") {
        res.writeHead(403, {
          "Content-Type": "text/html; charset=utf-8",
          "cf-mitigated": "challenge",
        });
        res.end(
          "<html><title>Just a moment...</title><script src='https://challenges.cloudflare.com/turnstile/v0/api.js'></script></html>",
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mockOrigin.listen(0, "127.0.0.1", resolve));
    const port = (mockOrigin.address() as AddressInfo).port;
    const originBase = `http://127.0.0.1:${port}`;

    try {
      // 1. Auth-gated URL stops cleanly without bypassing
      const privateRes = await replicateArtifactToCloudAgent({
        repoDir: tmpRepo,
        urlOrPath: `${originBase}/private-artifact`,
      });
      assert.equal(privateRes.status, "auth_required");
      assert.ok(privateRes.nextStepHint?.includes("Copy"));

      // 2. Anti-bot / Turnstile-gated URL stops cleanly without bypassing
      const gatedRes = await replicateArtifactToCloudAgent({
        repoDir: tmpRepo,
        urlOrPath: `${originBase}/gated-artifact`,
      });
      assert.equal(gatedRes.status, "challenge_gated");
      assert.ok(gatedRes.gateReason?.includes("verification"));

      // 3. Public URL replicates UI + synthesizes RUBRIC.md + pre-wires HubSpot & Slack connectors
      const okRes = await replicateArtifactToCloudAgent({
        repoDir: tmpRepo,
        urlOrPath: `${originBase}/retention-desk.jsx`,
      });
      assert.equal(okRes.status, "ok");
      assert.equal(okRes.inferredTitle, "Client Retention Desk");
      assert.equal(okRes.artifactKind, "react");
      assert.ok(okRes.artifactPath && fs.existsSync(okRes.artifactPath));
      assert.ok(okRes.rubricPath && fs.existsSync(okRes.rubricPath));
      assert.ok(okRes.wiredConnectors.includes("hubspot"));
      assert.ok(okRes.wiredConnectors.includes("slack-digest"));

      const rubric = fs.readFileSync(okRes.rubricPath!, "utf8");
      assert.ok(rubric.includes("Client Retention Desk"));
      assert.ok(rubric.includes("at-risk"));

      const connCfg = loadConnectorsConfig(tmpRepo);
      assert.ok(connCfg.sources.some((s) => s.type === "hubspot"));
      assert.ok(connCfg.notifications.some((n) => n.type === "slack-webhook"));

      // 4. Browser Setup Wizard `/setup/save-artifact` accepts `artifact_url` directly
      const config = loadConfig({
        AGENT_SLUG: "url-wiz",
        AGENT_CLI: "mock",
        AGENT_REPO_DIR: tmpRepo,
        AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
      });
      const setupUi = await startUiServer({
        config,
        port: 0,
        host: "127.0.0.1",
        enableLocalSetupWizard: true,
      });
      try {
        const resp = await fetch(`http://127.0.0.1:${setupUi.port}/setup/save-artifact`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            artifact_url: `${originBase}/retention-desk.jsx`,
          }).toString(),
          redirect: "manual",
        });
        assert.equal(resp.status, 303);
        assert.ok((resp.headers.get("location") ?? "").includes("flash="));
      } finally {
        await setupUi.close();
      }
    } finally {
      await new Promise<void>((resolve) => mockOrigin.close(() => resolve()));
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it("ships zero-build bin/liftoff.mjs shim, install.sh, and llms.txt for 1-prompt AI installation", () => {
    const repoRoot = process.cwd();
    assert.ok(fs.existsSync(path.join(repoRoot, "bin", "liftoff.mjs")));
    assert.ok(fs.existsSync(path.join(repoRoot, "install.sh")));
    assert.ok(fs.existsSync(path.join(repoRoot, "llms.txt")));

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-bootstrap-test-"));
    const destDir = path.join(tmpHome, "CloudAgents", "gtm-radar");
    try {
      const out = execFileSync(
        process.execPath,
        [path.join(repoRoot, "bin", "liftoff.mjs"), "bootstrap", "GTM Radar", "--dest", destDir],
        {
          env: { ...process.env, HOME: tmpHome },
          encoding: "utf8",
        },
      );
      const parsed = JSON.parse(out) as { status: string; projectDir: string };
      assert.equal(parsed.status, "bootstrapped");
      assert.equal(parsed.projectDir, destDir);
      assert.ok(fs.existsSync(path.join(destDir, "ONBOARDING.md")));
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });
});
