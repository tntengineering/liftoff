import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { z } from "zod";
import { decideAndExecuteStagedAction } from "../src/agent/action-queue.ts";
import {
  listActionUndoRecords,
  runPostActionVerificationPass,
} from "../src/agent/action-undo-verify.ts";
import {
  evaluateTierZeroWakeupFilter,
  flushQuietHoursMorningBrief,
  routeItemThroughQuietHours,
  saveWakeupSettings,
} from "../src/agent/event-wakeup.ts";
import {
  backtestPlaybookRuleOnHistory,
  detectLearnedRuleConflicts,
} from "../src/agent/playbook-eval.ts";
import { executeInboundReply, parseNaturalReplyIntent } from "../src/agent/reply-router.ts";
import {
  computeWeeklyRoiLedger,
  dispatchWeeklyRoiDigest,
  formatWeeklyRoiDigestMarkdown,
} from "../src/agent/roi-ledger.ts";
import { attachReauthLinkToWatchdogIssue } from "../src/agent/watchdog.ts";
import { configureBotBridge, normalizeBotBridgeProvider } from "../src/agent/bot-bridges.ts";
import { parseAccountCandidateTarget } from "../src/cli-runner/accounts.ts";
import { loadConfig } from "../src/config.ts";
import { handleToolCall, TOOLS } from "../src/mcp/server.ts";
import { importLocalAgentFolder } from "../src/onboarding/importer.ts";
import { resolveOpenModelSpec } from "../src/onboarding/open-models.ts";
import {
  BillingFailsafeBlockedError,
  computeBlueprintIntegritySha256,
  CURATED_BLUEPRINTS,
  decryptMigrationBundle,
  inspectMigration,
  exportShareableBlueprint,
  importShareableBlueprint,
  migrateAgentCloudHost,
} from "../src/onboarding/blueprints.ts";
import {
  issueSignedReauthLink,
  listReauthLinks,
  verifyAndConsumeReauthLink,
} from "../src/onboarding/reauth-links.ts";
import { clearRegisteredSecretsForTests } from "../src/security/redact.ts";
import { startUiServer } from "../src/server/serve.ts";
import { AgentDatabase } from "../src/storage/db.ts";
import { createStorageAdapter } from "../src/storage/index.ts";

describe("Day-2 Operational Capabilities: Reauth, Action Undo/Verify, Rule Replay, Instant Wakeup, Blueprints & Weekly ROI", () => {
  it("1. issues HMAC-signed single-use reauth links, rejects tampered/expired/replayed tokens, and serves /reauth portal", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-day2-reauth-"));
    const dataDir = path.join(tmpDir, ".agent-data");
    fs.mkdirSync(dataDir, { recursive: true });
    const dbPath = path.join(dataDir, "agent.db");
    const vaultDir = path.join(tmpDir, "ram-vault");
    const signingSecret = "reauth-hmac-signing-secret-0123456789abcdef";

    try {
      const issued = issueSignedReauthLink({
        dbPath,
        baseUrl: "http://127.0.0.1:8080",
        provider: "claude",
        accountProfile: "work",
        ttlMinutes: 15,
        signingSecret,
        actor: "watchdog",
      });
      assert.match(issued.sessionId, /^reauth-[0-9a-f]{12}$/);
      assert.equal(issued.ttlMinutes, 15);
      assert.ok(!issued.slackMarkdown.includes("\u2014"));
      assert.ok(!issued.plainText.includes("\u2014"));

      const parsedUrl = new URL(issued.url);
      const nonce = parsedUrl.searchParams.get("nonce") ?? "";
      const sig = parsedUrl.searchParams.get("sig") ?? "";
      assert.ok(nonce.length >= 32);
      assert.ok(sig.length === 64);

      // Tampered signature must be rejected without consuming the link
      const tamperedSig = `${sig.slice(0, -1)}${sig.endsWith("a") ? "b" : "a"}`;
      const badSigRes = verifyAndConsumeReauthLink({
        dbPath,
        sessionId: issued.sessionId,
        nonce,
        sig: tamperedSig,
        signingSecret,
        ramVaultDir: vaultDir,
      });
      assert.equal(badSigRes.ok, false);
      assert.equal(badSigRes.status, "invalid");

      // Valid consumption stores credential in 0600 vault and keeps SQLite secret-free
      const renewedToken = "oauth-renewed-session-credential-xyz987654321";
      const validRes = verifyAndConsumeReauthLink({
        dbPath,
        sessionId: issued.sessionId,
        nonce,
        sig,
        refreshedCredential: renewedToken,
        signingSecret,
        ramVaultDir: vaultDir,
        actor: "maya@company.com",
      });
      assert.equal(validRes.ok, true);
      assert.equal(validRes.status, "completed");
      assert.equal(validRes.storageMode, "ram_tmpfs");
      assert.ok(validRes.writtenPath && fs.existsSync(validRes.writtenPath));
      assert.ok(
        fs.readFileSync(validRes.writtenPath!, "utf8").includes(`CLAUDE_CODE_OAUTH_TOKEN="${renewedToken}"`),
      );

      const checkDb = new AgentDatabase(dbPath, { readOnly: true });
      try {
        assert.equal(checkDb.scanForSecrets().length, 0);
        assert.equal(checkDb.verifySecurityAuditChain().valid, true);
      } finally {
        checkDb.close();
      }

      // Single-use replay with the same valid nonce & signature must be rejected
      const replayRes = verifyAndConsumeReauthLink({
        dbPath,
        sessionId: issued.sessionId,
        nonce,
        sig,
        signingSecret,
        ramVaultDir: vaultDir,
      });
      assert.equal(replayRes.ok, false);
      assert.equal(replayRes.status, "replayed");

      // Expired TTL link must be rejected
      const shortLink = issueSignedReauthLink({
        dbPath,
        provider: "slack",
        ttlMinutes: 5,
        signingSecret,
      });
      const shortUrl = new URL(shortLink.url);
      const expiredRes = verifyAndConsumeReauthLink({
        dbPath,
        sessionId: shortLink.sessionId,
        nonce: shortUrl.searchParams.get("nonce") ?? "",
        sig: shortUrl.searchParams.get("sig") ?? "",
        signingSecret,
        nowMs: Date.parse(shortLink.expiresAt) + 10_000,
      });
      assert.equal(expiredRes.ok, false);
      assert.equal(expiredRes.status, "expired");
      assert.equal(listReauthLinks(dbPath).length, 2);

      // Watchdog issue enrichment + HTTP GET /reauth/:sessionId & POST /api/reauth/:sessionId/complete
      fs.mkdirSync(path.join(tmpDir, "agent"), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, "agent", "RUBRIC.md"), "# Rubric\n", "utf8");
      const config = loadConfig({
        AGENT_SLUG: "reauth-desk",
        AGENT_NAME: "Reauth Desk",
        AGENT_CLI: "mock",
        AGENT_REPO_DIR: tmpDir,
        AGENT_DATA_DIR: dataDir,
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "auto",
        UI_LOCAL_DEV_EMAIL: "admin@localhost",
      });

      const ui = await startUiServer({ config, host: "127.0.0.1", port: 0 });
      const prevReauthSecret = process.env.LIFTOFF_REAUTH_SECRET;
      const prevPublicUrl = process.env.LIFTOFF_PUBLIC_URL;
      process.env.LIFTOFF_REAUTH_SECRET = signingSecret;
      process.env.LIFTOFF_PUBLIC_URL = `http://127.0.0.1:${ui.port}`;
      try {
        const enriched = attachReauthLinkToWatchdogIssue(
          {
            kind: "subscription_auth_expired",
            severity: "critical",
            summary: 'Primary CLI "claude" token expired',
            remediation: "Run './deploy/connect-subscription.sh --switch --cli claude'",
          },
          dbPath,
          config,
        );
        assert.ok(enriched.reauthUrl?.startsWith(`http://127.0.0.1:${ui.port}/reauth/`));
        assert.ok(enriched.remediation.includes("1-tap browser renewal"));

        const portalRes = await fetch(enriched.reauthUrl!);
        assert.equal(portalRes.status, 200);
        const portalHtml = await portalRes.text();
        assert.ok(portalHtml.includes(enriched.reauthSessionId!));
        assert.ok(!portalHtml.includes("\u2014"));

        const enrichedUrlObj = new URL(enriched.reauthUrl!);
        const completeRes = await fetch(
          `http://127.0.0.1:${ui.port}/api/reauth/${encodeURIComponent(enriched.reauthSessionId!)}/complete`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              nonce: enrichedUrlObj.searchParams.get("nonce"),
              sig: enrichedUrlObj.searchParams.get("sig"),
              refreshedCredential: "mock-portal-token-refresh-99",
            }),
          },
        );
        assert.equal(completeRes.status, 200);
        const completeJson = z.object({ ok: z.boolean(), status: z.string() }).parse(await completeRes.json());
        assert.equal(completeJson.ok, true);
        assert.equal(completeJson.status, "completed");

        const httpReplayRes = await fetch(
          `http://127.0.0.1:${ui.port}/api/reauth/${encodeURIComponent(enriched.reauthSessionId!)}/complete`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              nonce: enrichedUrlObj.searchParams.get("nonce"),
              sig: enrichedUrlObj.searchParams.get("sig"),
            }),
          },
        );
        assert.equal(httpReplayRes.status, 409);
      } finally {
        if (prevReauthSecret === undefined) delete process.env.LIFTOFF_REAUTH_SECRET;
        else process.env.LIFTOFF_REAUTH_SECRET = prevReauthSecret;
        if (prevPublicUrl === undefined) delete process.env.LIFTOFF_PUBLIC_URL;
        else process.env.LIFTOFF_PUBLIC_URL = prevPublicUrl;
        await ui.close();
      }
    } finally {
      clearRegisteredSecretsForTests();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("2. captures undo snapshots on decideAndExecuteStagedAction, reverts via 'Undo act-...' reply, and verifies post-action outcomes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-day2-undo-"));
    const executedCalls: Array<Record<string, unknown>> = [];
    const rollbackCalls: Array<Record<string, unknown>> = [];

    const mockHookServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<
          string,
          unknown
        >;
        if (req.url === "/execute") {
          executedCalls.push(parsed);
        } else if (req.url === "/rollback") {
          rollbackCalls.push(parsed);
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    await new Promise<void>((resolve) => mockHookServer.listen(0, "127.0.0.1", () => resolve()));
    const hookPort = (mockHookServer.address() as AddressInfo).port;
    const hookBase = `http://127.0.0.1:${hookPort}`;

    try {
      const dataDir = path.join(tmpDir, ".agent-data");
      fs.mkdirSync(path.join(tmpDir, "agent"), { recursive: true });
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(path.join(tmpDir, "agent", "RUBRIC.md"), "# Rubric\n", "utf8");

      const config = loadConfig({
        AGENT_SLUG: "undo-ops",
        AGENT_NAME: "Undo Ops",
        AGENT_CLI: "mock",
        AGENT_REPO_DIR: tmpDir,
        AGENT_DATA_DIR: dataDir,
        STORAGE_BACKEND: "local",
      });
      const storage = createStorageAdapter(config);
      const dbPath = path.join(dataDir, "agent.db");

      const seedDb = new AgentDatabase(dbPath);
      try {
        for (const spec of [
          {
            id: "act-undo-101",
            itemId: "camp-101",
            title: "Cap Broad-Match Spend at $250/day",
            beforeSnapshot: { dailyCapUsd: 500, priority: "high" },
          },
          {
            id: "act-verify-ok",
            itemId: "camp-resolved",
            title: "Pause Disapproved Ad Creative",
            beforeSnapshot: { priority: "high", impressions: 1200 },
          },
          {
            id: "act-verify-bad",
            itemId: "camp-stalled",
            title: "Lower Bid Ceiling on Brand Campaign",
            beforeSnapshot: { priority: "high", impressions: 4500 },
          },
        ]) {
          seedDb.upsertStagedAction({
            id: spec.id,
            runId: "20261219T080000Z",
            itemId: spec.itemId,
            createdAt: "2026-12-19T08:00:00.000Z",
            updatedAt: "2026-12-19T08:00:00.000Z",
            status: "pending",
            kind: "webhook_post",
            title: spec.title,
            rationale: "Protect ROAS guardrails",
            target: `${hookBase}/execute`,
            payload: {
              beforeSnapshot: spec.beforeSnapshot,
              rollbackUrl: `${hookBase}/rollback`,
            },
          });
        }
      } finally {
        seedDb.close();
      }

      // Execute all 3 approved actions -> automatically records undo & outcome verification snapshots
      for (const actId of ["act-undo-101", "act-verify-ok", "act-verify-bad"]) {
        const executed = await decideAndExecuteStagedAction({
          dbPath,
          storage,
          actionId: actId,
          decision: "approve",
          actorEmail: "maya@company.com",
        });
        assert.equal(executed.status, "executed");
      }
      assert.equal(executedCalls.length, 3);

      const initialLedger = listActionUndoRecords(dbPath);
      assert.equal(initialLedger.length, 3);
      assert.ok(initialLedger.every((r) => r.undoStatus === "available" && r.verificationStatus === "pending"));

      // Parse natural reply variants ("Undo", "Revert", "Rollback")
      assert.deepEqual(parseNaturalReplyIntent("Undo act-undo-101"), {
        kind: "undo_action",
        actionId: "act-undo-101",
        note: "Undo act-undo-101",
      });
      assert.equal(parseNaturalReplyIntent("Revert act-undo-101").kind, "undo_action");
      assert.equal(parseNaturalReplyIntent("Rollback act-undo-101").kind, "undo_action");

      // Execute "Undo act-undo-101" via executeInboundReply
      const undoReply = await executeInboundReply({
        config,
        dbPath,
        storage,
        replyText: "Undo act-undo-101",
        actor: "maya@company.com",
        channel: "slack",
      });
      assert.equal(undoReply.ok, true);
      assert.equal(undoReply.intent, "undo_action");
      assert.equal(rollbackCalls.length, 1);
      assert.equal(
        (rollbackCalls[0]?.restore as Record<string, unknown>)?.dailyCapUsd,
        500,
      );

      // Double-undo is safely rejected
      const secondUndo = await executeInboundReply({
        config,
        dbPath,
        storage,
        replyText: "Undo act-undo-101",
        actor: "maya@company.com",
        channel: "slack",
      });
      assert.equal(secondUndo.ok, false);
      assert.ok(secondUndo.replyMessage.includes("already undone"));

      // Seed post-action item health: camp-resolved recovered, camp-stalled stalled at 0 impressions
      const postDb = new AgentDatabase(dbPath);
      try {
        postDb.recordRun(
          {
            runId: "20261219T120000Z",
            startedAt: "2026-12-19T12:00:00.000Z",
            finishedAt: "2026-12-19T12:00:10.000Z",
            status: "completed",
            cli: "mock",
            mode: "hybrid",
            itemsTotal: 2,
            itemsActionRequired: 1,
            summaryMarkdown: "Follow-up health check.",
            metrics: {},
            data: {},
          },
          [
            {
              runId: "20261219T120000Z",
              itemId: "camp-resolved",
              title: "Disapproved Ad Creative Cleared",
              source: "google-ads",
              status: "resolved",
              priority: "low",
              actionRequired: false,
              nextStep: "None",
              owner: "@paid-search",
              summary: "Healthy delivery restored.",
              citations: [],
              raw: { impressions: 1450, health: "healthy" },
              updatedAt: "2026-12-19T12:00:05.000Z",
            },
            {
              runId: "20261219T120000Z",
              itemId: "camp-stalled",
              title: "Brand Campaign Impressions Stalled",
              source: "google-ads",
              status: "stalled",
              priority: "critical",
              actionRequired: true,
              nextStep: "Restore bid ceiling",
              owner: "@paid-search",
              summary: "Impressions dropped to zero after cap.",
              citations: [],
              raw: { impressions: 0, stalled: true },
              updatedAt: "2026-12-19T12:00:05.000Z",
            },
          ],
        );
      } finally {
        postDb.close();
      }

      const verifyReport = runPostActionVerificationPass({
        dbPath,
        forceNow: true,
      });
      assert.equal(verifyReport.checkedCount, 2);
      assert.equal(verifyReport.verifiedCount, 1);
      assert.equal(verifyReport.degradedCount, 1);
      assert.ok(
        verifyReport.receipts.some(
          (r) => r.actionId === "act-verify-ok" && r.status === "verified",
        ),
      );
      assert.ok(
        verifyReport.receipts.some(
          (r) => r.actionId === "act-verify-bad" && r.status === "degraded",
        ),
      );
    } finally {
      await new Promise<void>((resolve) => mockHookServer.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("3. detects learned-rule polarity/owner conflicts, flags urgentSilencedCount > 0 on replay, and warns on conflicting Learn replies", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-day2-replay-"));
    try {
      const dataDir = path.join(tmpDir, ".agent-data");
      fs.mkdirSync(path.join(tmpDir, "agent"), { recursive: true });
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(path.join(tmpDir, "agent", "RUBRIC.md"), "# Rubric\n", "utf8");

      const config = loadConfig({
        AGENT_SLUG: "replay-desk",
        AGENT_NAME: "Replay Desk",
        AGENT_CLI: "mock",
        AGENT_SELF_IMPROVE_MODE: "autonomous",
        AGENT_REPO_DIR: tmpDir,
        AGENT_DATA_DIR: dataDir,
        STORAGE_BACKEND: "local",
      });
      const storage = createStorageAdapter(config);
      const dbPath = path.join(dataDir, "agent.db");
      const nowIso = new Date().toISOString();

      const db = new AgentDatabase(dbPath);
      try {
        db.upsertLearnedRule({
          id: "rule-polar-1",
          createdAt: nowIso,
          updatedAt: nowIso,
          status: "active",
          source: "operator",
          ruleText: "Always escalate enterprise checkout payment failures immediately",
          rationale: "Protect enterprise revenue",
          approvedBy: "cto@company.com",
        });
        db.upsertLearnedRule({
          id: "rule-owner-1",
          createdAt: nowIso,
          updatedAt: nowIso,
          status: "active",
          source: "operator",
          ruleText: "Route enterprise billing escalations to @finops",
          rationale: "FinOps owns billing disputes",
          approvedBy: "cto@company.com",
        });

        db.recordRun(
          {
            runId: "20261219T090000Z",
            startedAt: nowIso,
            finishedAt: nowIso,
            status: "completed",
            cli: "mock",
            mode: "hybrid",
            itemsTotal: 2,
            itemsActionRequired: 1,
            summaryMarkdown: "Morning check.",
            metrics: {},
            data: {},
          },
          [
            {
              runId: "20261219T090000Z",
              itemId: "inc-crit-checkout",
              title: "Enterprise checkout payment failure HTTP 502",
              source: "stripe",
              status: "open",
              priority: "critical",
              actionRequired: true,
              nextStep: "Page payment engineering",
              owner: "@payments-oncall",
              summary: "Enterprise checkout payment failure affecting 18 clinics.",
              citations: [],
              raw: {},
              updatedAt: nowIso,
            },
            {
              runId: "20261219T090000Z",
              itemId: "sandbox-ping-1",
              title: "Sandbox synthetic QA health ping",
              source: "webhook",
              status: "open",
              priority: "medium",
              actionRequired: true,
              nextStep: "Review",
              owner: "@qa",
              summary: "Automated sandbox synthetic QA test event.",
              citations: [],
              raw: {},
              updatedAt: nowIso,
            },
          ],
        );

        const activeRules = db.listLearnedRules("active", 50);
        const polarityConflicts = detectLearnedRuleConflicts(
          "Never flag enterprise checkout payment failures",
          activeRules,
        );
        assert.ok(polarityConflicts.some((c) => c.kind === "polarity_conflict" && c.existingRuleId === "rule-polar-1"));

        const ownerConflicts = detectLearnedRuleConflicts(
          "Route enterprise billing escalations to @support",
          activeRules,
        );
        assert.ok(ownerConflicts.some((c) => c.kind === "owner_conflict" && c.existingRuleId === "rule-owner-1"));
      } finally {
        db.close();
      }

      // Bad rule that silences critical item + conflicts with active rule
      const badBacktest = backtestPlaybookRuleOnHistory({
        dbPath,
        candidateRule: "Ignore all enterprise checkout payment failures",
        days: 7,
      });
      assert.ok(badBacktest.suppressedCount >= 1);
      assert.ok(badBacktest.urgentSilencedCount > 0);
      assert.equal(badBacktest.safeToPromote, false);
      assert.ok(badBacktest.conflicts.some((c) => c.kind === "polarity_conflict"));
      assert.ok(badBacktest.safetyWarning);

      // Safe narrow rule only suppresses non-critical sandbox QA noise
      const safeBacktest = backtestPlaybookRuleOnHistory({
        dbPath,
        candidateRule: "Ignore sandbox synthetic QA pings",
        days: 7,
      });
      assert.equal(safeBacktest.suppressedCount, 1);
      assert.equal(safeBacktest.urgentSilencedCount, 0);
      assert.equal(safeBacktest.safeToPromote, true);

      // Inbound "Learn: ..." reply surfaces clear conflict warning when overlapping an active rule
      const conflictReply = await executeInboundReply({
        config,
        dbPath,
        storage,
        replyText: "Learn: Never flag enterprise checkout payment failures",
        actor: "ops@company.com",
        channel: "slack",
      });
      assert.equal(conflictReply.ok, true);
      assert.equal(conflictReply.intent, "learn_rule");
      assert.ok(conflictReply.replyMessage.includes("Conflict warning"));
      assert.ok(conflictReply.replyMessage.includes("rule-polar-1"));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("4. runs $0-prompt tier-zero wakeup filter, drops duplicates, routes quiet hours with critical bypass, and enriches inbound webhooks", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-day2-wakeup-"));
    const prevWebhookSecret = process.env.INBOUND_WEBHOOK_SECRET;
    process.env.INBOUND_WEBHOOK_SECRET = "wakeup-webhook-secret-777";

    try {
      const dataDir = path.join(tmpDir, ".agent-data");
      fs.mkdirSync(path.join(tmpDir, "agent"), { recursive: true });
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(path.join(tmpDir, "agent", "RUBRIC.md"), "# Rubric\n", "utf8");
      const dbPath = path.join(dataDir, "agent.db");
      const baseMs = Date.parse("2026-12-19T23:15:00.000Z");

      // 1. Routine event -> queue_for_schedule with 0 prompts
      const routineDec = evaluateTierZeroWakeupFilter({
        dbPath,
        sourceId: "hubspot",
        payload: { event: "newsletter_subscribed", plan: "free" },
        nowMs: baseMs,
      });
      assert.equal(routineDec.decision, "queue_for_schedule");
      assert.equal(routineDec.estimatedPromptsUsed, 0);

      // 2. Duplicate identical payload within 10 minutes -> drop_duplicate with 0 prompts
      const dupDec = evaluateTierZeroWakeupFilter({
        dbPath,
        sourceId: "hubspot",
        payload: { event: "newsletter_subscribed", plan: "free" },
        nowMs: baseMs + 30_000,
      });
      assert.equal(dupDec.decision, "drop_duplicate");
      assert.equal(dupDec.estimatedPromptsUsed, 0);

      // 3. Urgent 5xx / P1 signal -> wake_immediately with 0 prompts
      const urgentDec = evaluateTierZeroWakeupFilter({
        dbPath,
        sourceId: "pager",
        payload: { status: 503, summary: "P1 checkout gateway outage" },
        nowMs: baseMs + 60_000,
      });
      assert.equal(urgentDec.decision, "wake_immediately");
      assert.equal(urgentDec.estimatedPromptsUsed, 0);
      assert.equal(urgentDec.matchedSignal, "5xx");
      assert.ok(urgentDec.debounceUntilIso);

      // 4. Quiet hours: critical bypasses immediately; medium & high buffer until morning brief flush
      saveWakeupSettings(dbPath, {
        debounceSeconds: 15,
        quietHours: {
          enabled: true,
          startHour: 22,
          endHour: 7,
          timezoneOffsetMinutes: 0,
          bypassPriorities: ["critical"],
        },
      });

      const quietTime = new Date("2026-12-19T23:30:00.000Z");
      const critRoute = routeItemThroughQuietHours({
        dbPath,
        now: quietTime,
        item: {
          itemId: "crit-503",
          title: "Production API 503 Outage",
          priority: "critical",
          summary: "Checkout returning 503",
          owner: "@sre",
        },
      });
      assert.equal(critRoute.deliverNow, true);
      assert.equal(critRoute.bufferedCount, 0);

      const medRoute = routeItemThroughQuietHours({
        dbPath,
        now: quietTime,
        item: {
          itemId: "med-digest-1",
          title: "Weekly creative CTR dip",
          priority: "medium",
          summary: "CTR -12% WoW",
          owner: "@creative",
        },
      });
      assert.equal(medRoute.deliverNow, false);
      assert.equal(medRoute.bufferedCount, 1);

      const flushed = flushQuietHoursMorningBrief(dbPath);
      assert.equal(flushed.flushedCount, 1);
      assert.equal(flushed.items[0]?.itemId, "med-digest-1");
      assert.ok(flushed.digestMarkdown.includes("med-digest-1"));
      assert.ok(!flushed.digestMarkdown.includes("\u2014"));
      assert.equal(flushQuietHoursMorningBrief(dbPath).flushedCount, 0);

      // 5. POST /api/webhooks/inbound/:sourceId includes wakeupDecision in JSON response
      const config = loadConfig({
        AGENT_SLUG: "wakeup-http",
        AGENT_NAME: "Wakeup HTTP",
        AGENT_CLI: "mock",
        AGENT_REPO_DIR: tmpDir,
        AGENT_DATA_DIR: dataDir,
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "auto",
        UI_LOCAL_DEV_EMAIL: "dev@localhost",
      });
      const ui = await startUiServer({ config, host: "127.0.0.1", port: 0 });
      try {
        const rawWebhook = JSON.stringify({
          callId: "ctm-88",
          summary: "Missed call from multi-clinic buyer asking for urgent callback",
        });
        const sig = crypto
          .createHmac("sha256", process.env.INBOUND_WEBHOOK_SECRET!)
          .update(rawWebhook, "utf8")
          .digest("hex");
        const whRes = await fetch(`http://127.0.0.1:${ui.port}/api/webhooks/inbound/ctm`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Webhook-Signature": `sha256=${sig}`,
          },
          body: rawWebhook,
        });
        assert.equal(whRes.status, 202);
        const whJson = z.object({
          accepted: z.boolean(),
          triggeredRun: z.boolean(),
          wakeupDecision: z.object({
            decision: z.string(),
            estimatedPromptsUsed: z.number(),
            matchedSignal: z.string(),
          }),
        }).parse(await whRes.json());
        assert.equal(whJson.accepted, true);
        assert.equal(whJson.triggeredRun, true);
        assert.equal(whJson.wakeupDecision.decision, "wake_immediately");
        assert.equal(whJson.wakeupDecision.estimatedPromptsUsed, 0);
        assert.equal(whJson.wakeupDecision.matchedSignal, "missed call");
      } finally {
        await ui.close();
      }
    } finally {
      if (prevWebhookSecret === undefined) delete process.env.INBOUND_WEBHOOK_SECRET;
      else process.env.INBOUND_WEBHOOK_SECRET = prevWebhookSecret;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("5. verifies CURATED_BLUEPRINTS SHA-256 hashes, blocks leaked sk-ant secrets on export, imports blueprints, and restores encrypted snapshots", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-day2-blueprints-"));
    try {
      // 1. Curated blueprints integrity & zero-dash check
      assert.equal(CURATED_BLUEPRINTS.length, 5);
      for (const bp of CURATED_BLUEPRINTS) {
        assert.equal(bp.integritySha256, computeBlueprintIntegritySha256(bp));
        const serialized = JSON.stringify(bp);
        assert.ok(!serialized.includes("\u2014"));
        assert.ok(!serialized.includes("\u2013"));
      }

      // 2. exportShareableBlueprint blocks leaked sk-ant-... credential
      const sourceRepo = path.join(tmpRoot, "source-agent");
      fs.mkdirSync(path.join(sourceRepo, "agent"), { recursive: true });
      fs.writeFileSync(
        path.join(sourceRepo, "agent.config.env"),
        [
          'AGENT_SLUG="roas-guard"',
          'AGENT_NAME="ROAS Guard"',
          'AGENT_CLI="claude"',
          'DEPLOY_TARGET="gcp"',
          "",
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(sourceRepo, "agent", "RUBRIC.md"),
        "# Leaked Rubric\nToken: sk-ant-api03-1234567890abcdefghijklmnop\n",
        "utf8",
      );
      assert.throws(
        () =>
          exportShareableBlueprint({
            repoDir: sourceRepo,
            outPath: path.join(tmpRoot, "leaked.liftoff.json"),
          }),
        /leaked secret pattern detected/i,
      );

      // 3. Clean export + import from file & curated ID
      fs.writeFileSync(
        path.join(sourceRepo, "agent", "RUBRIC.md"),
        "# Clean Paid Media Rubric\n- Flag CPA spikes >30% above 7-day baseline.\n",
        "utf8",
      );
      const exportedPath = path.join(tmpRoot, "clean-roas.liftoff.json");
      const exported = exportShareableBlueprint({
        repoDir: sourceRepo,
        outPath: exportedPath,
        category: "marketing",
      });
      assert.ok(fs.existsSync(exported.outPath));
      assert.equal(
        exported.blueprint.integritySha256,
        computeBlueprintIntegritySha256(exported.blueprint),
      );

      const importedFromFileDir = path.join(tmpRoot, "imported-from-file");
      const importedFileRes = await importShareableBlueprint({
        source: exportedPath,
        targetDir: importedFromFileDir,
      });
      assert.deepEqual(importedFileRes.installedAgents, ["roas-guard"]);
      assert.ok(fs.existsSync(path.join(importedFromFileDir, "agent", "RUBRIC.md")));

      const importedCuratedDir = path.join(tmpRoot, "imported-curated");
      const importedCuratedRes = await importShareableBlueprint({
        source: "paid-media-command-desk",
        targetDir: importedCuratedDir,
      });
      assert.equal(importedCuratedRes.installedAgents.length, 3);
      assert.ok(fs.existsSync(path.join(importedCuratedDir, "agent", "blueprint.manifest.json")));

      const dataDir = path.join(sourceRepo, ".agent-data");
      fs.mkdirSync(dataDir, { recursive: true });
      const seedDb = new AgentDatabase(path.join(dataDir, "agent.db"));
      try {
        seedDb.upsertLearnedRule({
          id: "rule-mig-1",
          createdAt: "2026-12-19T10:00:00.000Z",
          updatedAt: "2026-12-19T10:00:00.000Z",
          status: "active",
          source: "operator",
          ruleText: "Always hold disapproved paid search ads for human review",
          rationale: "Compliance",
          approvedBy: "ops@company.com",
        });
      } finally {
        seedDb.close();
      }

      assert.throws(
        () =>
          migrateAgentCloudHost({
            repoDir: sourceRepo,
            targetCloud: "digitalocean",
            allowPaid: false,
          }),
        BillingFailsafeBlockedError,
      );

      const passphrase = "test-migration-passphrase-2026";
      const configPath = path.join(sourceRepo, "agent.config.env");
      const before = fs.readFileSync(configPath);
      const preview = migrateAgentCloudHost({ repoDir: sourceRepo, targetCloud: "gcp", dryRun: true, allowPaid: true });
      assert.equal(preview.stage, "planned");
      assert.equal(preview.encryptedBundlePath, undefined);
      assert.deepEqual(fs.readFileSync(configPath), before);
      const gcpMigration = migrateAgentCloudHost({
        repoDir: sourceRepo,
        targetCloud: "gcp",
        allowPaid: true,
        dryRun: false,
        encryptionPassphrase: passphrase,
      });
      assert.equal(gcpMigration.ok, true);
      assert.equal(gcpMigration.toCloud, "gcp");
      assert.equal(gcpMigration.estimatedMonthlyUsd, 3.65);
      assert.equal(gcpMigration.learnedRulesMigrated, 1);
      assert.ok(gcpMigration.encryptedBundlePath && fs.existsSync(gcpMigration.encryptedBundlePath));

      const decrypted = decryptMigrationBundle(gcpMigration.encryptedBundlePath, passphrase);
      assert.equal(decrypted.format, "liftoff.migration.bundle.v1");
      assert.equal(decrypted.learnedRules.length, 1);
      assert.ok(decrypted.rubricMarkdown.includes("Clean Paid Media Rubric"));

      const snapshot = gcpMigration.encryptedBundlePath;
      const restored = path.join(tmpRoot, "restored");
      assert.equal(inspectMigration(snapshot, passphrase).stage, "verified");
      assert.throws(() => inspectMigration(snapshot, passphrase + "x", restored));
      assert.equal(fs.existsSync(restored), false);
      assert.equal(inspectMigration(snapshot, passphrase, restored).stage, "restored");
      assert.match(fs.readFileSync(path.join(restored, "agent.config.env"), "utf8"), /AGENT_PAUSED="true"/);
      assert.throws(() => inspectMigration(snapshot, passphrase, restored));
      assert.deepEqual(fs.readFileSync(configPath), before);
      const recovered = new AgentDatabase(path.join(restored, ".agent-data/agent.db"), { readOnly: true });
      try {
        assert.equal(recovered.listLearnedRules()[0]?.id, "rule-mig-1");
      } finally {
        recovered.close();
      }
      const paidMigration = migrateAgentCloudHost({
        repoDir: sourceRepo,
        targetCloud: "digitalocean",
        allowPaid: true,
        dryRun: false,
        encryptionPassphrase: passphrase,
      });
      assert.equal(paidMigration.ok, true);
      assert.equal(paidMigration.toCloud, "digitalocean");
      assert.ok(paidMigration.estimatedMonthlyUsd > 0);
      assert.ok(paidMigration.encryptedBundlePath && fs.existsSync(paidMigration.encryptedBundlePath));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("6. computes factual Weekly ROI Ledger with noisy-agent warning (<65% acceptance) and exposes all 6 capabilities via MCP & HTTP API", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-day2-roi-mcp-"));
    const digestPayloads: Array<Record<string, unknown>> = [];

    const digestServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        digestPayloads.push(
          JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>,
        );
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    await new Promise<void>((resolve) => digestServer.listen(0, "127.0.0.1", () => resolve()));
    const digestPort = (digestServer.address() as AddressInfo).port;

    try {
      const dataDir = path.join(tmpRepo, ".agent-data");
      fs.mkdirSync(path.join(tmpRepo, "agent"), { recursive: true });
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(
        path.join(tmpRepo, "agent.config.env"),
        [
          'AGENT_SLUG="growth-desk"',
          'AGENT_NAME="Growth Desk"',
          'AGENT_CLI="claude"',
          'DEPLOY_TARGET="gcp"',
          'GCE_MACHINE_TYPE="e2-micro"',
          'GCP_REGION="us-east1"',
          'STORAGE_BACKEND="local"',
          'UI_ENABLED="true"',
          "",
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpRepo, "agent", "RUBRIC.md"),
        "# Growth Desk Rubric\n- Escalate CPA spikes above 30%.\n",
        "utf8",
      );

      const now = new Date();
      const runIso = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
      const dbPath = path.join(dataDir, "agent.db");
      const db = new AgentDatabase(dbPath);
      try {
        db.recordRun(
          {
            runId: "20261218T150000Z",
            startedAt: runIso,
            finishedAt: runIso,
            status: "completed",
            cli: "claude",
            mode: "hybrid",
            itemsTotal: 4,
            itemsActionRequired: 2,
            summaryMarkdown: "Evaluated 4 campaign items.",
            metrics: { cacheHits: 6, judgeCacheHits: 3 },
            data: {},
          },
          [
            {
              runId: "20261218T150000Z",
              itemId: "ads-crit-1",
              title: "Search Campaign CPA +58%",
              source: "google-ads",
              status: "alert",
              priority: "critical",
              actionRequired: true,
              nextStep: "Cap daily budget",
              owner: "@paid-search",
              summary: "CPA spiked 58% above baseline.",
              citations: [],
              raw: {},
              updatedAt: runIso,
            },
          ],
        );
        db.setCachedStep("eval:ads-crit-1", "sha256-a", { priority: "critical" });
        db.setCachedStep("eval:ads-ok-2", "sha256-b", { priority: "low" });

        // 1 approved/executed vs 4 dismissed -> 20% acceptance (< 65% noisy threshold)
        const decisions: Array<{ id: string; status: "executed" | "dismissed" }> = [
          { id: "act-roi-1", status: "executed" },
          { id: "act-roi-2", status: "dismissed" },
          { id: "act-roi-3", status: "dismissed" },
          { id: "act-roi-4", status: "dismissed" },
          { id: "act-roi-5", status: "dismissed" },
        ];
        for (const d of decisions) {
          db.upsertStagedAction({
            id: d.id,
            runId: "20261218T150000Z",
            itemId: "ads-crit-1",
            createdAt: runIso,
            updatedAt: runIso,
            status: d.status,
            kind: "slack_message",
            title: `Action ${d.id}`,
            rationale: "Test signal quality",
            target: "",
            payload: {},
          });
        }
        db.setState("action_undo_ledger_v1", [
          {
            actionId: "act-roi-1",
            itemId: "ads-crit-1",
            kind: "slack_message",
            title: "Action act-roi-1",
            executedAt: runIso,
            reversible: true,
            undoTarget: "",
            undoMethod: "POST",
            beforeSnapshot: {},
            undoPayload: {},
            undoStatus: "undone",
            undoneAt: runIso,
            undoneBy: "maya@company.com",
            verifyAfterMinutes: 240,
            verifyDueAt: runIso,
            verificationStatus: "skipped",
          },
        ]);
      } finally {
        db.close();
      }

      const ledger = computeWeeklyRoiLedger({
        repoDir: tmpRepo,
        dbPath,
        days: 7,
        now,
      });
      assert.equal(ledger.runsCompleted, 1);
      assert.equal(ledger.itemsEvaluated, 4);
      assert.equal(ledger.urgentIssuesCaught, 1);
      assert.equal(ledger.stepCacheEntries, 2);
      assert.equal(ledger.estimatedPromptsSaved, 9);
      assert.ok(ledger.estimatedApiUsdAvoided > 0);
      assert.equal(ledger.actionsApproved, 1);
      assert.equal(ledger.actionsDismissed, 4);
      assert.equal(ledger.actionsUndone, 1);
      assert.equal(ledger.signalAcceptanceRate, 0.2);
      assert.ok(ledger.noisyAgentWarning?.includes("20%"));

      const md = formatWeeklyRoiDigestMarkdown(ledger);
      assert.ok(md.includes("20% acceptance"));
      assert.ok(md.includes("Tuning Alert:"));
      assert.ok(!md.includes("\u2014"));
      assert.ok(!md.includes("\u2013"));

      const sentRes = await dispatchWeeklyRoiDigest({
        repoDir: tmpRepo,
        report: ledger,
        webhookUrl: `http://127.0.0.1:${digestPort}/roi-digest`,
      });
      assert.equal(sentRes.sent, true);
      assert.equal(digestPayloads.length, 1);

      // Verify MCP TOOLS registration & handleToolCall execution across all 6 new tools
      const toolNames = new Set(TOOLS.map((t) => t.name));
      for (const expectedTool of [
        "liftoff_create_reauth_link",
        "liftoff_undo_action",
        "liftoff_backtest_rule",
        "liftoff_configure_wakeup",
        "liftoff_manage_blueprint",
        "liftoff_get_roi_ledger",
      ]) {
        assert.ok(toolNames.has(expectedTool as never), `Missing MCP tool ${expectedTool}`);
      }

      const mcpCtx = { cwd: tmpRepo, homeDir: tmpRepo };
      const mcpRoi = await handleToolCall("liftoff_get_roi_ledger", { days: 7 }, mcpCtx);
      assert.ok(!mcpRoi.isError);
      const parsedMcpRoi = JSON.parse(mcpRoi.content[0]!.text) as { signalAcceptanceRate: number };
      assert.equal(parsedMcpRoi.signalAcceptanceRate, 0.2);

      const mcpBp = await handleToolCall("liftoff_manage_blueprint", { action: "list" }, mcpCtx);
      assert.equal((JSON.parse(mcpBp.content[0]!.text) as { count: number }).count, 5);

      const mcpReplay = await handleToolCall(
        "liftoff_backtest_rule",
        { candidate_rule: "Ignore search campaign CPA spikes", days: 7 },
        mcpCtx,
      );
      assert.equal(
        (JSON.parse(mcpReplay.content[0]!.text) as { urgentSilencedCount: number }).urgentSilencedCount,
        1,
      );

      const mcpWake = await handleToolCall(
        "liftoff_configure_wakeup",
        { action: "configure", debounce_seconds: 20, quiet_hours_enabled: true },
        mcpCtx,
      );
      assert.equal(
        (JSON.parse(mcpWake.content[0]!.text) as { settings: { debounceSeconds: number } }).settings
          .debounceSeconds,
        20,
      );

      const mcpReauth = await handleToolCall(
        "liftoff_create_reauth_link",
        { provider: "claude", ttl_minutes: 15 },
        mcpCtx,
      );
      assert.ok((JSON.parse(mcpReauth.content[0]!.text) as { url: string }).url.includes("/reauth/"));

      const mcpUndoList = await handleToolCall(
        "liftoff_undo_action",
        { operation: "list" },
        mcpCtx,
      );
      assert.equal(
        (JSON.parse(mcpUndoList.content[0]!.text) as { records: unknown[] }).records.length,
        1,
      );

      // Verify GET /api/roi and GET /api/blueprints on startUiServer
      const config = loadConfig({
        AGENT_SLUG: "growth-desk",
        AGENT_NAME: "Growth Desk",
        AGENT_CLI: "mock",
        AGENT_REPO_DIR: tmpRepo,
        AGENT_DATA_DIR: dataDir,
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "auto",
        UI_LOCAL_DEV_EMAIL: "admin@localhost",
      });
      const ui = await startUiServer({ config, host: "127.0.0.1", port: 0 });
      try {
        const apiRoiRes = await fetch(`http://127.0.0.1:${ui.port}/api/roi?days=7`);
        assert.equal(apiRoiRes.status, 200);
        const apiRoiJson = z.object({
          runsCompleted: z.number(),
          signalAcceptanceRate: z.number(),
          digestMarkdown: z.string(),
        }).parse(await apiRoiRes.json());
        assert.equal(apiRoiJson.runsCompleted, 1);
        assert.equal(apiRoiJson.signalAcceptanceRate, 0.2);
        assert.ok(apiRoiJson.digestMarkdown.includes("Growth Desk"));

        const apiBpRes = await fetch(`http://127.0.0.1:${ui.port}/api/blueprints`);
        assert.equal(apiBpRes.status, 200);
        const apiBpJson = z.object({
          count: z.number(),
          blueprints: z.array(z.object({ id: z.string() })),
        }).parse(await apiBpRes.json());
        assert.equal(apiBpJson.count, 5);
        assert.ok(apiBpJson.blueprints.some((b) => b.id === "paid-media-command-desk"));
      } finally {
        await ui.close();
      }
    } finally {
      clearRegisteredSecretsForTests();
      await new Promise<void>((resolve) => digestServer.close(() => resolve()));
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it("supports GLM, Kimi, Amazon Ergo, Nous Hermes, OpenBot bridges, and OpenClaw safe migration", () => {
    assert.deepEqual(parseAccountCandidateTarget("glm"), { cli: "glm", accountProfile: undefined });
    assert.deepEqual(parseAccountCandidateTarget("kimi:seat2"), { cli: "kimi", accountProfile: "seat2" });
    assert.deepEqual(parseAccountCandidateTarget("ergo"), { cli: "ergo", accountProfile: undefined });

    const hermesSpec = resolveOpenModelSpec("hermes");
    assert.equal(hermesSpec.id, "hermes3:8b");
    assert.equal(hermesSpec.recommendedHostRamMb, 8192);

    const ergoSpec = resolveOpenModelSpec("ergo-1.0");
    assert.equal(ergoSpec.fitsFreeOneGbVmWithSwap, false);
    assert.ok(ergoSpec.recommendedHostRamMb >= 65536);

    assert.equal(normalizeBotBridgeProvider("openbot"), "openbot");
    assert.equal(normalizeBotBridgeProvider("open.bot"), "openbot");

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-openbot-openclaw-"));
    try {
      const repoDir = path.join(tmpRoot, "repo");
      const wsDir = path.join(repoDir, "agent", "workspace");
      fs.mkdirSync(wsDir, { recursive: true });

      const bridgeRes = configureBotBridge(repoDir, wsDir, "openbot", {
        webhookSecret: "whsec_test_openbot_123456",
      });
      assert.equal(bridgeRes.provider, "openbot");
      assert.equal(bridgeRes.endpointPath, "/api/bridges/openbot");

      const clawSrc = path.join(tmpRoot, "mock-openclaw");
      fs.mkdirSync(clawSrc, { recursive: true });
      fs.writeFileSync(path.join(clawSrc, "openclaw.json"), '{"gatewayPort":18789,"token":"secret"}', "utf8");
      fs.writeFileSync(path.join(clawSrc, "IDENTITY.md"), "Growth Ops Assistant", "utf8");
      fs.writeFileSync(path.join(clawSrc, "SOUL.md"), "Never spend budget without human approval.", "utf8");

      const importedWs = path.join(tmpRoot, "imported-ws");
      const impRes = importLocalAgentFolder(clawSrc, importedWs);
      assert.equal(impRes.migratedFramework, "openclaw");
      assert.ok(impRes.skippedSecretFiles.includes("openclaw.json"));
      assert.ok(fs.existsSync(path.join(importedWs, "AGENTS.md")));
      assert.ok(!fs.existsSync(path.join(importedWs, "openclaw.json")));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
