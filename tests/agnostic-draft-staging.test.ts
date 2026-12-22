import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { z } from "zod";
import { addConnectorPreset, loadConnectorsConfig } from "../src/agent/connectors.ts";
import { loadConfig } from "../src/config.ts";
import { executeLiftoffMcpTool } from "../src/mcp/server.ts";
import {
  auditStagedContentQa,
  buildHumanImpactReceipt,
  computeCleanVisualDiff,
  createStagedDraftTwin,
  detectStagingProvider,
  inspectAndRewriteLivePublishCall,
} from "../src/security/draft-staging.ts";
import {
  enrollTeamGuardrails,
  evaluatePreToolUseHook,
} from "../src/security/team-guardrails.ts";
import { setVaultSecrets } from "../src/security/vault.ts";
import { startUiServer } from "../src/server/serve.ts";
import { AgentDatabase } from "../src/storage/db.ts";

describe("Platform-Agnostic Draft-First Staging Twins (Webflow, Shopify, WordPress, HubSpot CMS, Sheets & REST)", () => {
  it("detects CMS/storefront/spreadsheet surfaces agnostically and rewrites direct live-publish payloads into isolated drafts", () => {
    // 1. WordPress `status: "publish"` -> `"draft"`
    const wp = inspectAndRewriteLivePublishCall({
      targetUrl: "https://site.example.org/wp-json/wp/v2/pages/42",
      payload: { title: "Pricing", content: "<p>Updated tiers</p>", status: "publish" },
    });
    assert.equal(wp.provider, "wordpress");
    assert.equal(wp.isCmsOrLiveDocumentWrite, true);
    assert.equal(wp.attemptedDirectLivePublish, true);
    assert.equal(wp.draftOnlyPayload.status, "draft");
    assert.equal(wp.promoteLivePayload.status, "publish");

    // 2. Webflow `isDraft: false` -> `true`
    const wf = inspectAndRewriteLivePublishCall({
      connectorId: "webflow",
      toolName: "update_item",
      payload: { isDraft: false, fieldData: { name: "Hero", slug: "hero" } },
    });
    assert.equal(wf.provider, "webflow");
    assert.equal(wf.attemptedDirectLivePublish, true);
    assert.equal(wf.draftOnlyPayload.isDraft, true);
    assert.equal(wf.promoteLivePayload.isDraft, false);

    // 3. Shopify `published: true` -> `false`
    const shopify = inspectAndRewriteLivePublishCall({
      targetUrl: "https://acme.myshopify.com/admin/api/2025-10/pages/88.json",
      payload: { title: "Summer Drop", body_html: "<h1>Drop</h1>", published: true },
    });
    assert.equal(shopify.provider, "shopify");
    assert.equal(shopify.attemptedDirectLivePublish, true);
    assert.equal(shopify.draftOnlyPayload.published, false);
    assert.equal(shopify.promoteLivePayload.published, true);

    // 4. HubSpot CMS `state: "PUBLISHED"` -> `"DRAFT"`
    const hs = inspectAndRewriteLivePublishCall({
      targetUrl: "https://api.hubapi.com/cms/v3/pages/site-pages/99",
      payload: { name: "Enterprise Landing", state: "PUBLISHED" },
    });
    assert.equal(hs.provider, "hubspot-cms");
    assert.equal(hs.attemptedDirectLivePublish, true);
    assert.equal(hs.draftOnlyPayload.state, "DRAFT");
    assert.equal(hs.promoteLivePayload.state, "PUBLISHED");

    // 5. Strapi `publishedAt` -> `null` in draft
    const strapi = inspectAndRewriteLivePublishCall({
      provider: "strapi",
      toolName: "update_page",
      payload: { title: "Docs", content: "Updated", publishedAt: "2026-12-21T00:00:00Z" },
    });
    assert.equal(strapi.draftOnlyPayload.publishedAt, null);
    assert.ok(typeof strapi.promoteLivePayload.publishedAt === "string");

    // 6. Spreadsheet `=` formula-cell overwrite protection
    const sheets = inspectAndRewriteLivePublishCall({
      connectorId: "google-sheets",
      toolName: "update_cells",
      beforeCells: { B12: "=SUM(B2:B11)", C4: "420" },
      payload: { cells: { B12: "9500", C4: "510" } },
    });
    assert.equal(sheets.provider, "sheets");
    assert.equal(sheets.isCmsOrLiveDocumentWrite, true);
    assert.equal(sheets.formulaOverwritesBlocked.length, 1);
    assert.match(sheets.formulaOverwritesBlocked[0]!, /B12/);

    // 7. Generic custom CMS detection
    assert.equal(
      detectStagingProvider({ targetUrl: "https://cms.internal.example/api/v1/articles/7" }),
      "generic-cms",
    );
  });

  it("runs Pre-Publish QA and builds Plain-English Human Impact Receipts normalizing micros and cents", () => {
    const badFindings = auditStagedContentQa(
      '<h1>Title One</h1><h1>Duplicate H1</h1><p>Lorem ipsum [TODO: replace] <a href="">Click</a> <img src="http://cdn.test.io/hero.png" /></p><script>alert(1)</script>',
      "Draft Page",
      ["D10 (=AVERAGE(D2:D9))"],
    );
    const codes = new Set(badFindings.map((f) => f.code));
    assert.ok(codes.has("formula_cell_overwrite"));
    assert.ok(codes.has("unsafe_inline_script"));
    assert.ok(codes.has("placeholder_text"));
    assert.ok(codes.has("broken_or_empty_link"));
    assert.ok(codes.has("insecure_http_asset"));
    assert.ok(codes.has("missing_img_alt"));
    assert.ok(codes.has("multiple_h1"));

    const cleanHtml =
      '<h1>Enterprise Cloud Agents</h1><p>Predictable flat seats with automated staging previews.</p><img src="https://cdn.test.io/diagram.png" alt="Architecture diagram" />';
    const cleanFindings = auditStagedContentQa(cleanHtml, "Enterprise Cloud Agents");
    assert.equal(cleanFindings.length, 0);

    const diff = computeCleanVisualDiff(
      "<h1>Old Heading</h1><p>Legacy copy paragraph.</p>",
      cleanHtml,
    );
    const receipt = buildHumanImpactReceipt({
      provider: "webflow",
      beforeTitle: "Old Heading",
      afterTitle: "Enterprise Cloud Agents",
      beforeBody: "<h1>Old Heading</h1><p>Legacy copy paragraph.</p>",
      afterBody: cleanHtml,
      diffBlocks: diff,
      qaFindings: cleanFindings,
      rawPayload: { daily_budget_micros: 450_000_000, unit_amount_cents: 19_900 },
    });
    assert.equal(receipt.qaPassed, true);
    assert.ok(receipt.beforeAfterLines.some((l) => l.includes("$450.00")));
    assert.ok(receipt.beforeAfterLines.some((l) => l.includes("$199.00")));
  });

  it("intercepts direct live CMS/storefront/spreadsheet MCP calls in PreToolUse and registers agnostic connector presets", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-cms-hook-"));
    try {
      fs.writeFileSync(path.join(tmpDir, "agent.config.env"), 'AGENT_NAME="Marketing Ops"\n', "utf8");

      // Register agnostic CMS presets without hardcoding to a single vendor
      for (const preset of ["webflow", "shopify", "wordpress", "hubspot-cms", "ghost", "strapi", "cms-rest"]) {
        addConnectorPreset(tmpDir, path.join(tmpDir, "agent", "workspace"), preset, {
          target: `https://${preset}.example.org`,
        });
      }
      const connCfg = loadConnectorsConfig(tmpDir);
      assert.equal(connCfg.sources.length, 7);

      enrollTeamGuardrails({
        repoDir: tmpDir,
        role: "marketer",
        actorEmail: "maya@company.com",
      });

      const shopifyHook = evaluatePreToolUseHook(
        {
          session_id: "sess-shop-1",
          tool_name: "mcp__shopify__update_page",
          tool_input: {
            title: "BFCM Landing Page",
            body_html: "<h1>BFCM Early Access</h1><p>Starts Friday at midnight.</p>",
            published: true,
          },
        },
        { repoDir: tmpDir },
      );

      assert.equal(shopifyHook.decision, "stage_approval");
      assert.equal(shopifyHook.claudeHookOutput.hookSpecificOutput.permissionDecision, "deny");
      assert.ok(shopifyHook.stagedActionId?.startsWith("act-stg-"));
      assert.match(shopifyHook.reason, /\/actions\/act-stg-[a-z0-9-]+\/preview/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("captures live baselines, serves Side-by-Side Visual Preview HTML, promotes with Vault-scoped auth, and rolls back in 1 click", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-cms-e2e-"));
    let liveCmsState: Record<string, unknown> = {
      id: "page-101",
      title: "Original Homepage Headline",
      content: "<h1>Original Homepage Headline</h1><p>Trusted by growth and revenue teams.</p>",
      isDraft: false,
    };
    const receivedAuthHeaders: string[] = [];
    const receivedMethods: string[] = [];

    const mockCmsServer = http.createServer((req, res) => {
      receivedAuthHeaders.push(String(req.headers.authorization ?? ""));
      receivedMethods.push(req.method ?? "GET");

      if (req.method === "GET" && req.url === "/v2/pages/page-101") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(liveCmsState));
        return;
      }

      if ((req.method === "PUT" || req.method === "POST") && req.url === "/v2/pages/page-101") {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
          liveCmsState = { ...liveCmsState, ...parsed };
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(liveCmsState));
        });
        return;
      }

      res.writeHead(404);
      res.end("Not Found");
    });

    await new Promise<void>((resolve) => mockCmsServer.listen(0, "127.0.0.1", () => resolve()));
    const cmsAddr = mockCmsServer.address();
    const cmsPort = typeof cmsAddr === "object" && cmsAddr ? cmsAddr.port : 0;
    const livePageUrl = `http://127.0.0.1:${cmsPort}/v2/pages/page-101`;

    let uiServer: Awaited<ReturnType<typeof startUiServer>> | undefined;
    try {
      const uiToken = "tok_editor_staging_test_12345";
      fs.mkdirSync(path.join(tmpDir, "agent", "workspace"), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, "agent.config.env"),
        [
          'AGENT_NAME="Brand Webflow & Storefront Desk"',
          'STORAGE_BACKEND="local"',
          'UI_ENABLED="true"',
          'UI_AUTH_MODE="token"',
          `UI_AUTH_TOKEN="${uiToken}"`,
          'ACTION_QUEUE_ENABLED="true"',
        ].join("\n") + "\n",
        "utf8",
      );

      // Encrypt CMS token inside LiftOff Vault (zero .env files and zero raw secrets in SQLite)
      const secretTokenVal = "wf_live_vault_token_987654321";
      setVaultSecrets(tmpDir, { WEBFLOW_API_TOKEN: secretTokenVal });

      // Stage update via createStagedDraftTwin (auto-fetches live baseline using Vault token)
      const staged = await createStagedDraftTwin({
        repoDir: tmpDir,
        provider: "webflow",
        liveTargetUrl: livePageUrl,
        authEnvVar: "WEBFLOW_API_TOKEN",
        actorEmail: "editor@company.com",
        proposedPayload: {
          title: "Updated 2026 Enterprise Headline",
          content:
            "<h1>Updated 2026 Enterprise Headline</h1><p>Run 24/7 cloud agents with isolated staging previews.</p>",
          isDraft: false,
        },
        promoteMethod: "PUT",
        fetchLiveBaseline: true,
      });

      assert.equal(staged.twin.beforeTitle, "Original Homepage Headline");
      assert.equal(staged.twin.afterTitle, "Updated 2026 Enterprise Headline");
      assert.equal(staged.twin.impactReceipt.qaPassed, true);
      assert.equal(liveCmsState.title, "Original Homepage Headline", "Live CMS must remain untouched while staged");
      assert.ok(receivedAuthHeaders.includes(`Bearer ${secretTokenVal}`), "Baseline GET used scoped Vault token");

      // Verify zero leaked secrets inside SQLite agent.db
      const dbPath = path.join(tmpDir, ".agent-data", "agent.db");
      const checkDb = new AgentDatabase(dbPath, { readOnly: true });
      try {
        assert.equal(checkDb.scanForSecrets().length, 0);
        const rawActionJson = JSON.stringify(checkDb.getStagedAction(staged.stagedAction.id));
        assert.ok(!rawActionJson.includes(secretTokenVal), "Raw Vault token must never appear in staged_actions");
      } finally {
        checkDb.close();
      }

      // Verify MCP `liftoff_staging_twin` list & preview
      const mcpList = await executeLiftoffMcpTool(
        "liftoff_staging_twin",
        { action: "list" },
        { cwd: tmpDir },
      );
      assert.equal(mcpList.isError, undefined);
      assert.ok(mcpList.content[0]!.text.includes(staged.twin.twinId));

      // Start UI server and inspect Side-by-Side Visual Preview + /actions queue
      const cfg = loadConfig({
        AGENT_REPO_DIR: tmpDir,
        AGENT_DATA_DIR: path.join(tmpDir, ".agent-data"),
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "token",
        UI_AUTH_TOKEN: uiToken,
        ACTION_QUEUE_ENABLED: "true",
      });
      uiServer = await startUiServer({ config: cfg, port: 0, host: "127.0.0.1" });
      const uiBase = `http://127.0.0.1:${uiServer.port}`;
      const basicAuth = `Basic ${Buffer.from(`admin:${uiToken}`, "utf8").toString("base64")}`;

      const previewResp = await fetch(`${uiBase}/actions/${staged.stagedAction.id}/preview`, {
        headers: { Authorization: basicAuth },
      });
      assert.equal(previewResp.status, 200);
      assert.ok((previewResp.headers.get("content-security-policy") ?? "").includes("frame-ancestors 'none'"));
      const previewHtml = await previewResp.text();
      assert.ok(previewHtml.includes("Original Homepage Headline"));
      assert.ok(previewHtml.includes("Updated 2026 Enterprise Headline"));
      assert.ok(previewHtml.includes("Pre-Publish QA Passed"));
      assert.ok(previewHtml.includes("<header"));
      assert.ok(previewHtml.includes("<nav"));
      assert.ok(previewHtml.includes("<main"));
      assert.ok(previewHtml.includes("<footer"));
      assert.ok(!previewHtml.includes("\u2014"), "Preview HTML must contain zero em-dashes");

      // 1-Click Promote to Production (`POST /actions/decide`)
      const promoteResp = await fetch(`${uiBase}/actions/decide`, {
        method: "POST",
        headers: {
          Authorization: basicAuth,
          "Content-Type": "application/json",
          Accept: "application/json",
          Origin: uiBase,
        },
        body: JSON.stringify({
          action_id: staged.stagedAction.id,
          decision: "approve",
        }),
      });
      assert.equal(promoteResp.status, 200);
      const promotedAction = z.object({ status: z.string() }).parse(await promoteResp.json());
      assert.equal(promotedAction.status, "executed");
      assert.equal(
        liveCmsState.title,
        "Updated 2026 Enterprise Headline",
        "Live CMS updated after human approval",
      );

      // 1-Click Rollback (`POST /actions/undo`) restores exact pre-change live baseline
      const undoResp = await fetch(`${uiBase}/actions/undo`, {
        method: "POST",
        headers: {
          Authorization: basicAuth,
          "Content-Type": "application/json",
          Accept: "application/json",
          Origin: uiBase,
        },
        body: JSON.stringify({ action_id: staged.stagedAction.id }),
      });
      assert.equal(undoResp.status, 200);
      const undoPayload = z.object({ ok: z.boolean() }).parse(await undoResp.json());
      assert.equal(undoPayload.ok, true);
      assert.equal(
        liveCmsState.title,
        "Original Homepage Headline",
        "Live CMS restored to exact pre-change baseline after 1-click Undo",
      );
      assert.ok(receivedMethods.includes("PUT"));
    } finally {
      if (uiServer) await uiServer.close();
      await new Promise<void>((resolve) => mockCmsServer.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
