import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { z } from "zod";
import { loadConfig } from "../src/config.ts";
import { executeLiftoffMcpTool } from "../src/mcp/server.ts";
import {
  formatRecommendationCardText,
  listMissingConnectorRequests,
  recommendAgentArchitecture,
  recordMissingConnectorRequest,
} from "../src/onboarding/recommender.ts";
import { startUiServer } from "../src/server/serve.ts";

describe("Natural-Language Stack Recommender & Missing-Connector Flagging", () => {
  it("stitches built-in connectors, multi-day ET schedules, Shadow Mode, Formula-Lock, and flags missing connectors like Fathom or Gong", () => {
    const plan = recommendAgentArchitecture(
      "Every Tue and Thu at 12:15 AM ET, pull Fathom call transcripts, ClickUp tasks, Slack threads, and Finance Google Sheets, score churn with Claude, and post nothing at first so we can compare runs side by side.",
    );

    const matchedIds = new Set(plan.matchedConnectors.map((c) => c.id));
    assert.ok(matchedIds.has("slack"), "Expected Slack connector match");
    assert.ok(matchedIds.has("clickup"), "Expected ClickUp connector match");
    assert.ok(matchedIds.has("sheets"), "Expected Google Sheets connector match");

    // Missing connector detection for Fathom
    assert.ok(
      plan.missingConnectors.some((m) => m.slug === "fathom"),
      "Expected Fathom to be detected as a missing native connector with workaround + flag link",
    );
    const fathomFlag = plan.missingConnectors.find((m) => m.slug === "fathom")!;
    assert.match(fathomFlag.flagIssueUrl, /github\.com\/tntengineering\/liftoff\/issues\/new/);
    assert.match(fathomFlag.flagIssueUrl, /labels=connector-request/);
    assert.ok(fathomFlag.workaroundCommand.includes("FATHOM_API_TOKEN"));

    // Trust stage & guardrails
    assert.equal(plan.recommendedTrustStage, "shadow");
    assert.equal(plan.recommendedModel.cli, "claude");
    assert.equal(plan.recommendedCloud.estimatedMonthlyUsd, 3.65);
    assert.match(plan.cliStitchScript, /--dry-run/);
    assert.doesNotMatch(plan.cliStitchScript, /--allow-paid/);
    assert.match(plan.copyPastePluginPrompt, /preview on my computer first/);
    assert.equal(recommendAgentArchitecture("Deploy to Cloudflare").recommendedCloud.estimatedMonthlyUsd, 5);
    assert.ok(plan.guardrails.some((g) => g.includes("Shadow Mode")));
    assert.ok(plan.guardrails.some((g) => g.includes("Formula-Lock")));
    assert.ok(plan.pluginInstallCommands.claudeCode.includes("/plugin marketplace add tntengineering/liftoff"));
    assert.ok(plan.cliStitchScript.includes("liftoff trust set shadow"));

    const formatted = formatRecommendationCardText(plan);
    assert.ok(formatted.includes("Fathom Call Recorder"));
    assert.ok(formatted.includes("/plugin install cloud-agent@liftoff"));
    assert.ok(!formatted.includes("\u2014"), "Formatted card must contain zero em-dashes");
  });

  it("detects CMS draft-first staging, External Client Outbox Quarantine, and unknown proper-noun SaaS tools", () => {
    const cmsPlan = recommendAgentArchitecture(
      "Connect Shopify and Webflow, sync data from OrbitERP, draft client emails in Gmail, and update pages every morning at 7am.",
    );

    const matchedIds = new Set(cmsPlan.matchedConnectors.map((c) => c.id));
    assert.ok(matchedIds.has("shopify"));
    assert.ok(matchedIds.has("webflow"));
    assert.ok(matchedIds.has("gmail"));
    assert.ok(cmsPlan.guardrails.some((g) => g.includes("Draft-First CMS Staging Twin")));
    assert.ok(cmsPlan.guardrails.some((g) => g.includes("External Client Outbox Quarantine")));

    // Dynamic unknown SaaS extraction (`from OrbitERP`)
    const orbitFlag = cmsPlan.missingConnectors.find((m) => m.slug === "orbiterp");
    assert.ok(orbitFlag, "Expected unknown proper-noun tool 'OrbitERP' to be flagged for connector request");
    assert.ok(orbitFlag.flagIssueUrl.includes("OrbitERP"));
  });

  it("persists and lists missing connector requests in SQLite and .agent-data/connector-requests.json", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-conn-req-"));
    try {
      const saved = recordMissingConnectorRequest({
        repoDir: tmpDir,
        connectorName: "Gong Revenue Intelligence",
        useCase: "Score sales call objections every weekday",
        requestedBy: "billy@company.com",
      });
      assert.equal(saved.connectorSlug, "gong-revenue-intelligence");
      assert.ok(saved.flagIssueUrl.includes("labels=connector-request"));

      const list = listMissingConnectorRequests(tmpDir);
      assert.equal(list.length, 1);
      assert.equal(list[0]!.displayName, "Gong Revenue Intelligence");
      assert.ok(fs.existsSync(path.join(tmpDir, ".agent-data", "connector-requests.json")));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("exposes liftoff_recommend_stack via MCP (with RBAC) and HTTP /api/recommend + /api/connector-requests", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-rec-http-"));
    try {
      fs.writeFileSync(path.join(tmpDir, "agent.config.env"), "AGENT_SLUG=rec-test\n");
      const planSchema = z.object({
        matchedConnectors: z.array(z.object({ id: z.string() })),
        missingConnectors: z.array(z.object({ slug: z.string() })),
      });
      // 1. MCP recommend action works for read-only HTTP viewer
      const viewerCtx = {
        cwd: tmpDir,
        homeDir: tmpDir,
        transport: "http" as const,
        viewer: {
          email: "viewer@company.com",
          role: "viewer" as const,
          canEdit: false,
          isAdmin: false,
          via: "token" as const,
        },
      };
      const mcpRec = await executeLiftoffMcpTool(
        "liftoff_recommend_stack",
        {
          action: "recommend",
          goal: "Pull HubSpot deals and Fathom calls every morning at 8am and post in Slack.",
        },
        viewerCtx,
      );
      assert.ok(!mcpRec.isError);
      const [content] = mcpRec.content;
      assert.ok(content);
      const mcpPlan = planSchema.parse(JSON.parse(content.text));
      assert.ok(mcpPlan.matchedConnectors.some((c) => c.id === "hubspot"));
      assert.ok(mcpPlan.missingConnectors.some((m) => m.slug === "fathom"));

      // Read-only viewer cannot mutate connector-requests ledger
      const blockedFlag = await executeLiftoffMcpTool(
        "liftoff_recommend_stack",
        {
          action: "flag_missing_connector",
          connector_name: "Fathom",
        },
        viewerCtx,
      );
      assert.equal(blockedFlag.isError, true);

      // Editor can flag missing connector via MCP
      const editorCtx = {
        ...viewerCtx,
        viewer: {
          email: "editor@company.com",
          role: "editor" as const,
          canEdit: true,
          isAdmin: false,
          via: "token" as const,
        },
      };
      const okFlag = await executeLiftoffMcpTool(
        "liftoff_recommend_stack",
        {
          action: "flag_missing_connector",
          connector_name: "Fathom",
          use_case: "Ingest client retention calls",
        },
        editorCtx,
      );
      assert.ok(!okFlag.isError);

      // 2. HTTP /api/recommend & /api/connector-requests
      const config = loadConfig({
        AGENT_SLUG: "rec-test",
        AGENT_NAME: "Recommender Test",
        AGENT_CLI: "mock",
        AGENT_REPO_DIR: tmpDir,
        AGENT_DATA_DIR: path.join(tmpDir, ".agent-data"),
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "token",
        UI_AUTH_TOKEN: "tok_rec_test_secret_999",
      });
      const ui = await startUiServer({ config, host: "127.0.0.1", port: 0 });
      const base = `http://127.0.0.1:${ui.port}`;
      try {
        const recRes = await fetch(
          `${base}/api/recommend?q=${encodeURIComponent("Watch WordPress pages and NetSuite invoices daily")}`,
          { headers: { Authorization: "Bearer tok_rec_test_secret_999" } },
        );
        assert.equal(recRes.status, 200);
        const recJson = planSchema.parse(await recRes.json());
        assert.ok(recJson.matchedConnectors.some((c) => c.id === "wordpress"));
        assert.ok(recJson.missingConnectors.some((m) => m.slug === "netsuite"));

        const postFlag = await fetch(`${base}/api/connector-requests`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer tok_rec_test_secret_999",
          },
          body: JSON.stringify({
            connectorName: "NetSuite ERP",
            useCase: "Daily AR aging sync",
          }),
        });
        assert.equal(postFlag.status, 200);

        const listRes = await fetch(`${base}/api/connector-requests`, {
          headers: { Authorization: "Bearer tok_rec_test_secret_999" },
        });
        assert.equal(listRes.status, 200);
        const listJson = z.object({ count: z.int().nonnegative() }).parse(await listRes.json());
        assert.equal(listJson.count, 2);
      } finally {
        await ui.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
