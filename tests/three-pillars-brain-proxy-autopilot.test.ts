import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { z } from "zod";
import {
  auditKnowledgeRepoForTeamBrain,
  ensureTeamBrainSchema,
  evaluateTwoModelConsensusGate,
  ingestCanonMarkdownFolder,
  queryTeamBrain,
  recordAtomicFact,
  recordBrainVerdict,
  upsertBrainEntity,
} from "../src/agent/team-brain.ts";
import { loadConfig } from "../src/config.ts";
import {
  buildDelegatedOAuthStart,
  buildZeroTerminalLaunchBundle,
  configureAutopilotMode,
  getCloudBrowserLauncher,
} from "../src/onboarding/browser-launch.ts";
import {
  discoverLocalMcpConnectorsForCloud,
  listVaultedMcpGrants,
  saveVaultedMcpGrant,
  startZeroKnowledgeMcpProxy,
  writeSanitizedWorkspaceMcpProxyConfig,
} from "../src/security/mcp-proxy.ts";
import { clearRegisteredSecretsForTests } from "../src/security/redact.ts";
import { startUiServer } from "../src/server/serve.ts";
import { AgentDatabase } from "../src/storage/db.ts";

describe("Three Pillars: Streamable HTTP /mcp + OpenAPI + Team Brain, Zero-Knowledge Proxy, and Browser Autopilot", () => {
  it("enforces Two-Plane Team Brain provenance, per-client ACLs, FTS5 canon search, and 2-model consensus", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-team-brain-"));
    try {
      const dbPath = path.join(tmpDir, "agent.db");
      const canonDir = path.join(tmpDir, "canon");
      fs.mkdirSync(canonDir, { recursive: true });
      fs.writeFileSync(
        path.join(canonDir, "google-ads-bidding.md"),
        "# Target CPA Guardrails\nNever raise daily campaign budgets by more than 20% in a single day.\n",
        "utf8",
      );

      ensureTeamBrainSchema(dbPath);
      const ingested = ingestCanonMarkdownFolder({ dbPath, folderPath: canonDir, trustTier: "gold" });
      assert.equal(ingested.indexedCount, 1);

      upsertBrainEntity({
        dbPath,
        entityId: "client-acme",
        kind: "client",
        name: "Acme Recovery",
        aclEmails: ["maya@tntgrowth.com"],
      });

      // Unverified CANON write must be rejected so chat hallucinations cannot poison Gold doctrine
      assert.throws(() =>
        recordAtomicFact({
          dbPath,
          entityId: "client-acme",
          provenance: "CANON",
          claim: "Raise budgets by 300% overnight",
        }),
      );

      recordAtomicFact({
        dbPath,
        entityId: "client-acme",
        provenance: "LIVE",
        claim: "Acme Q4 target CPA is $135 across Brand Search.",
        sourceRef: "hubspot",
      });
      recordBrainVerdict({
        dbPath,
        entityId: "client-acme",
        title: "Weekend Pacing Rule",
        verdict: "Hold weekend Search bids steady unless CPA exceeds $160.",
        decidedBy: "maya@tntgrowth.com",
      });

      // Unauthorized viewer cannot read client-acme facts
      const outsiderView = queryTeamBrain({
        dbPath,
        query: "CPA",
        viewerEmail: "outsider@other.com",
        isAdmin: false,
      });
      assert.equal(outsiderView.facts.length, 0);
      assert.equal(outsiderView.canonMatches.length, 1);

      // Authorized ACL member sees both Gold canon and client-acme LIVE facts + verdicts
      const mayaView = queryTeamBrain({
        dbPath,
        query: "CPA",
        viewerEmail: "maya@tntgrowth.com",
        isAdmin: false,
      });
      assert.equal(mayaView.facts.length, 1);
      assert.equal(mayaView.verdicts.length, 1);

      const consensusReject = await evaluateTwoModelConsensusGate({
        actionTitle: "Increase Acme budget +85% immediately",
        rationale: "Aggressive scale test",
        proposerCli: "claude",
        verifierCli: "gemini",
        canonContext: mayaView.canonMatches[0]?.bodyMarkdown,
        customVerifierFn: async () => ({
          verdict: "reject",
          reason: "Violates Gold 20%/day budget guardrail.",
        }),
      });
      assert.equal(consensusReject.approvedForExecution, false);
      assert.equal(consensusReject.heldInActionQueue, true);

      // Guided Git Markdown knowledge-repo migration (e.g. tnt-brain style repo)
      const mockRepoDir = path.join(tmpDir, "mock-company-brain");
      fs.mkdirSync(path.join(mockRepoDir, "wiki", "domains"), { recursive: true });
      fs.mkdirSync(path.join(mockRepoDir, "skills", "paid-media"), { recursive: true });
      fs.mkdirSync(path.join(mockRepoDir, "clients", "northstar-health"), { recursive: true });
      fs.writeFileSync(
        path.join(mockRepoDir, "wiki", "domains", "paid-search.md"),
        "# Paid Search Guardrails\nRequire conversion tracking QA before launching new campaigns.\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(mockRepoDir, "skills", "paid-media", "SKILL.md"),
        "# Paid Media Audit Skill\nInspect search query waste weekly.\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(mockRepoDir, "clients", "northstar-health", "context.md"),
        "# Northstar Health Context\n- Primary Q4 target CPA is $110 across Google Search.\n- Monthly paid media budget cap is $45,000.\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(mockRepoDir, "clients", "northstar-health", "secrets.md"),
        "# Do Not Migrate\nOPENAI_API_KEY=sk-proj-1234567890abcdefghijklmnop\n",
        "utf8",
      );

      const dryPlan = auditKnowledgeRepoForTeamBrain({
        sourceDir: mockRepoDir,
        dbPath,
        apply: false,
      });
      assert.equal(dryPlan.keepInGitHub.length, 2);
      assert.equal(dryPlan.moveToCloudVm.length, 2);
      assert.equal(dryPlan.secretFindings.length, 1);
      assert.equal(dryPlan.applied, undefined);

      const appliedPlan = auditKnowledgeRepoForTeamBrain({
        sourceDir: mockRepoDir,
        dbPath,
        apply: true,
      });
      assert.equal(appliedPlan.applied?.canonIndexedCount, 2);
      assert.equal(appliedPlan.applied?.entitiesUpsertedCount, 1);
      assert.equal(appliedPlan.applied?.liveFactsRecordedCount, 2);
      assert.equal(appliedPlan.applied?.skippedSecretFiles, 1);

      const migratedLookup = queryTeamBrain({
        dbPath,
        query: "Northstar",
        isAdmin: true,
      });
      assert.ok(migratedLookup.facts.some((f) => f.entityId === "client-northstar-health" && f.claim.includes("$110")));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("isolates Canva OAuth 2.1 tokens inside liftoff-mcp-proxy, blocks deletes, stages writes, and scrubs responses", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-zk-proxy-"));
    let receivedAuthHeader = "";
    let upstreamCallCount = 0;

    const mockCanvaServer = http.createServer(async (req, res) => {
      upstreamCallCount += 1;
      receivedAuthHeader = String(req.headers.authorization ?? "");
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const rpc = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id: number };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            designs: [{ id: "daf-101", title: "Q4 Ad Creative", leakedDebug: "canva_secret_tok_998877665544" }],
          },
        }),
      );
    });
    await new Promise<void>((resolve) => mockCanvaServer.listen(0, "127.0.0.1", () => resolve()));
    const upstreamPort = (mockCanvaServer.address() as AddressInfo).port;

    try {
      const vaultDir = path.join(tmpDir, "vault");
      const wsDir = path.join(tmpDir, "workspace");
      const dbPath = path.join(tmpDir, "agent.db");
      const localMcpPath = path.join(tmpDir, "local-claude-mcp.json");
      fs.writeFileSync(
        localMcpPath,
        JSON.stringify({
          mcpServers: {
            canva: { url: "https://mcp.canva.com/mcp" },
            "apple-notes": { command: "npx", args: ["apple-notes-mcp"] },
          },
        }),
        "utf8",
      );

      const discovered = discoverLocalMcpConnectorsForCloud([localMcpPath]);
      const canvaDisc = discovered.find((d) => d.connectorId === "canva");
      const notesDisc = discovered.find((d) => d.connectorId === "apple-notes");
      assert.equal(canvaDisc?.kind, "remote-http-mcp");
      assert.equal(canvaDisc?.requiresIndependentCloudOAuth, true);
      assert.equal(notesDisc?.kind, "laptop-hardware-only");

      saveVaultedMcpGrant(vaultDir, {
        connectorId: "canva",
        upstreamMcpUrl: `http://127.0.0.1:${upstreamPort}/mcp`,
        accessToken: "canva_secret_tok_998877665544",
        refreshToken: "canva_refresh_tok_112233445566",
        allowReadTools: true,
        stageWriteTools: true,
        blockDeleteTools: true,
        updatedAt: new Date().toISOString(),
      });

      const summaries = listVaultedMcpGrants(vaultDir);
      assert.equal(summaries.length, 1);
      assert.equal("accessToken" in summaries[0]!, false);

      const proxy = await startZeroKnowledgeMcpProxy({
        vaultDir,
        dbPath,
        fetchImpl: fetch,
      });
      try {
        const sanitizedPath = writeSanitizedWorkspaceMcpProxyConfig(wsDir, [
          { connectorId: "canva", proxyUrl: `${proxy.baseUrl}/mcp/canva` },
        ]);
        const wsMcpRaw = fs.readFileSync(sanitizedPath, "utf8");
        assert.ok(!wsMcpRaw.includes("canva_secret_tok"), "Workspace .mcp.json must contain zero tokens");

        // 1. Read tool executes upstream with injected Bearer token and scrubs leaked token in response
        const readRes = await fetch(`${proxy.baseUrl}/mcp/canva`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "search_designs", arguments: { query: "Q4" } },
          }),
        });
        const readBody = JSON.stringify(await readRes.json());
        assert.equal(receivedAuthHeader, "Bearer canva_secret_tok_998877665544");
        assert.ok(!readBody.includes("canva_secret_tok_998877665544"), "Proxy must scrub leaked tokens from upstream response");

        // 2. Delete tool is blocked at proxy boundary without calling upstream
        const delRes = await fetch(`${proxy.baseUrl}/mcp/canva`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name: "delete_design", arguments: { id: "daf-101" } },
          }),
        });
        const delJson = z.object({
          result: z.object({ isError: z.boolean() }),
        }).parse(await delRes.json());
        assert.equal(delJson.result.isError, true);
        assert.equal(upstreamCallCount, 1);

        // 3. Write tool is intercepted and staged into /actions Reply-to-Approve without calling upstream
        const writeRes = await fetch(`${proxy.baseUrl}/mcp/canva`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: { name: "publish_design", arguments: { id: "daf-101" } },
          }),
        });
        const writeTxt = JSON.stringify(await writeRes.json());
        assert.ok(writeTxt.includes("Staged in LiftOff /actions queue"));
        assert.equal(upstreamCallCount, 1);

        const checkDb = new AgentDatabase(dbPath, { readOnly: true });
        try {
          assert.equal(checkDb.listStagedActions({ status: "pending" }).length, 1);
        } finally {
          checkDb.close();
        }
      } finally {
        await proxy.close();
      }
    } finally {
      clearRegisteredSecretsForTests();
      await new Promise<void>((resolve) => mockCanvaServer.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("serves Streamable HTTP /mcp (for claude.ai Web), OpenAPI 3.1 /openapi.json (for Custom GPTs), /api/brain, and Browser Autopilot", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-http-mcp-openapi-"));
    try {
      const autopilot = configureAutopilotMode({
        repoDir: tmpRepo,
        recipeId: "ad-spend-guard",
        enableTwoModelConsensus: true,
      });
      assert.equal(autopilot.enabledDefaults.deltaCursorSkips, true);
      assert.equal(autopilot.enabledDefaults.twoModelConsensus, true);
      const rubricPath = path.join(tmpRepo, "agent", "RUBRIC.md");
      fs.writeFileSync(rubricPath, "# Rubric\n", "utf8");
      configureAutopilotMode({ repoDir: tmpRepo, enableTwoModelConsensus: true });
      assert.equal(fs.readFileSync(rubricPath, "utf8"), "# Rubric\n");
      assert.throws(() => configureAutopilotMode({
        repoDir: tmpRepo, recipeId: "call-lead-scorer",
      }), /confirm replacement/);

      const dcrStart = buildDelegatedOAuthStart({
        provider: "canva",
        callbackUrl: "http://127.0.0.1:8080/setup/oauth-callback",
      });
      assert.equal(dcrStart.mode, "oauth21-dcr");
      assert.equal(dcrStart.zeroClientIdSetup, true);

      const brokerStart = buildDelegatedOAuthStart({
        provider: "slack",
        brokerBaseUrl: "https://oauth.liftoff.example.com",
        callbackUrl: "http://127.0.0.1:8080/setup/oauth-callback",
      });
      assert.equal(brokerStart.mode, "delegated-broker");
      assert.equal(brokerStart.zeroClientIdSetup, true);

      const launchBundle = buildZeroTerminalLaunchBundle({ publicBaseUrl: "https://brain.example.com" });
      assert.ok(launchBundle.cloudShellUrl.includes("CLOUD_SHELL_TUTORIAL.md"));
      assert.ok(launchBundle.cloudRunDeployUrl.startsWith("https://deploy.cloud.run/"));
      assert.equal(launchBundle.remoteMcpEndpointExample, "https://brain.example.com/mcp");
      const launcherClouds = new Set(launchBundle.cloudBrowserLaunchers.map((l) => l.cloud));
      for (const expectedCloud of [
        "gcp",
        "cloudflare",
        "aws",
        "azure",
        "digitalocean",
        "fly",
        "render",
        "railway",
        "codespaces",
      ] as const) {
        assert.ok(launcherClouds.has(expectedCloud), `Missing 1-click browser launcher for ${expectedCloud}`);
      }
      assert.ok(getCloudBrowserLauncher("aws")?.launchUrl.includes("aws-lightsail.cfn.yaml"));
      assert.ok(getCloudBrowserLauncher("azure")?.launchUrl.includes("azuredeploy.json"));
      assert.ok(getCloudBrowserLauncher("cf")?.launchUrl.includes("deploy.workers.cloudflare.com"));
      assert.ok(getCloudBrowserLauncher("do")?.launchUrl.includes("cloud.digitalocean.com/apps/new"));

      const config = loadConfig({
        AGENT_SLUG: "online-ai-brain",
        AGENT_NAME: "Online AI Team Brain",
        AGENT_CLI: "mock",
        AGENT_REPO_DIR: tmpRepo,
        AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "token",
        UI_AUTH_TOKEN: "tok_online_ai_test_secret_123",
      });

      const ui = await startUiServer({ config, host: "127.0.0.1", port: 0 });
      const base = `http://127.0.0.1:${ui.port}`;
      try {
        // 1. OAuth Protected Resource discovery + OpenAPI 3.1 schema for Custom GPTs
        const prRes = await fetch(`${base}/.well-known/oauth-protected-resource`);
        assert.equal(prRes.status, 200);
        const prJson = z.object({ resource: z.string() }).parse(await prRes.json());
        assert.equal(prJson.resource, `${base}/mcp`);

        const oaRes = await fetch(`${base}/openapi.json`);
        assert.equal(oaRes.status, 200);
        const oaJson = z.object({
          openapi: z.string(),
          paths: z.object({ "/api/brain": z.object({}) }),
        }).parse(await oaRes.json());
        assert.equal(oaJson.openapi, "3.1.0");
        assert.ok("/api/brain" in oaJson.paths);

        // 2. Unauthenticated POST /mcp is rejected with 401 + WWW-Authenticate
        const unauthMcp = await fetch(`${base}/mcp`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
        });
        assert.equal(unauthMcp.status, 401);

        // 3. Authenticated Streamable HTTP POST /mcp returns Mcp-Session-Id + 34 tools
        const initMcp = await fetch(`${base}/mcp`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer tok_online_ai_test_secret_123",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        });
        assert.equal(initMcp.status, 200);
        const sessionId = initMcp.headers.get("mcp-session-id");
        assert.ok(sessionId && sessionId.length > 8);
        const listPayload = z.object({
          result: z.object({ tools: z.array(z.object({ name: z.string() })) }),
        }).parse(await initMcp.json());
        assert.equal(listPayload.result.tools.length, 42);

        // 4. Custom GPT / REST online AI POST & GET /api/brain
        const writeBrain = await fetch(`${base}/api/brain`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer tok_online_ai_test_secret_123",
          },
          body: JSON.stringify({
            entityId: "client-orbit",
            entityName: "Orbit SaaS",
            provenance: "LIVE",
            claim: "Orbit SaaS enterprise pipeline target ROAS is 4.2x.",
          }),
        });
        assert.equal(writeBrain.status, 200);

        const readBrain = await fetch(`${base}/api/brain?q=Orbit`, {
          headers: { Authorization: "Bearer tok_online_ai_test_secret_123" },
        });
        assert.equal(readBrain.status, 200);
        const readBrainJson = z.object({
          facts: z.array(z.object({ claim: z.string() })),
        }).parse(await readBrain.json());
        assert.equal(readBrainJson.facts.length, 1);
      } finally {
        await ui.close();
      }
    } finally {
      clearRegisteredSecretsForTests();
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});
