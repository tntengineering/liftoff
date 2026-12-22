import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { z } from "zod";
import {
  evaluateTeamActionRbac,
  handleBotBridgeOperation,
  verifyBotBridgeHttpRequest,
} from "../src/agent/bot-bridges.ts";
import { assertReadOnlySqlQuery } from "../src/agent/connectors.ts";
import { configureSpecialtyJudge } from "../src/agent/specialty-judges.ts";
import { loadConfig, parseEnvFileContent } from "../src/config.ts";
import {
  evaluateOpenModelRamFailsafe,
  OpenModelRamFailsafeError,
  resolveOpenModelSpec,
} from "../src/onboarding/open-models.ts";
import {
  signOutboundWebhookHeaders,
  verifyInboundWebhookSignature,
} from "../src/security/webhook-verify.ts";
import type { ViewerContext } from "../src/server/auth.ts";
import { upsertTeamMember } from "../src/server/multiplayer.ts";
import { startUiServer } from "../src/server/serve.ts";
import {
  AgentDatabase,
  publishDatabaseToStorage,
  type StagedActionRecord,
} from "../src/storage/db.ts";
import { createStorageAdapter, STORAGE_KEYS } from "../src/storage/index.ts";

const operationResult = z.object({ ok: z.boolean() });
const stagedAction = z.object({ id: z.string(), status: z.string() });
const actionSnapshot = z.object({ stagedActions: z.array(stagedAction) });

const GUARDED_ENV_KEYS = [
  "AGENT_SLUG",
  "AGENT_NAME",
  "AGENT_CLI",
  "AGENT_ACCOUNT_PROFILE",
  "AGENT_FALLBACK_CLIS",
  "AGENT_QUOTA_POLICY",
  "AGENT_MODEL",
  "AGENT_MODE",
  "AGENT_SANDBOX",
  "AGENT_LOCKDOWN",
  "AGENT_REPO_DIR",
  "AGENT_DATA_DIR",
  "STORAGE_BACKEND",
  "AGENT_JUDGE_MODEL",
  "AGENT_JUDGE_PROVIDER",
  "AGENT_JUDGE_ENDPOINT",
  "AGENT_JUDGE_THRESHOLD",
  "OLLAMA_HOST",
  "VPS_RAM_MB",
  "GCE_MACHINE_TYPE",
  "GCP_PROJECT_ID",
  "GCP_REGION",
  "GCP_ZONE",
  "AGENT_BILLING_FAILSAFE",
  "UI_ENABLED",
  "UI_AUTH_MODE",
  "UI_AUTH_TOKEN",
  "UI_ADMIN_EMAILS",
  "UI_LOCAL_DEV_EMAIL",
  "CLAUDE_DUET_WEBHOOK_SECRET",
  "OPENAI_DOTS_WEBHOOK_SECRET",
  "REPLY_WEBHOOK_SECRET",
  "INBOUND_WEBHOOK_SECRET",
  "INBOUND_WEBHOOK_SECRET_REPLY",
  "OUTBOUND_WEBHOOK_URL",
  "ALLOW_PRIVATE_NETWORK_SOURCES",
] as const;

async function withRestoredEnv(fn: () => Promise<void> | void): Promise<void> {
  const saved = new Map<string, string | undefined>();
  for (const key of GUARDED_ENV_KEYS) {
    saved.set(key, process.env[key]);
  }
  try {
    await fn();
  } finally {
    for (const [key, val] of saved.entries()) {
      if (val === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = val;
      }
    }
  }
}

function seedBridgeSqliteFixtures(dbPath: string, actionIds: readonly string[]): void {
  const db = new AgentDatabase(dbPath);
  try {
    const nowIso = "2026-12-19T08:00:00Z";
    db.recordRun(
      {
        runId: "run-sec-probe-001",
        startedAt: nowIso,
        finishedAt: nowIso,
        status: "completed",
        cli: "gemini",
        mode: "pipeline",
        itemsTotal: 2,
        itemsActionRequired: 1,
        summaryMarkdown: "Ad spend alert staged for approval.",
        metrics: { cacheHits: 0, evaluatedCount: 2 },
        data: {},
      },
      [
        {
          runId: "run-sec-probe-001",
          itemId: "acct-sec-1",
          title: "Search Campaign Spend Spike",
          source: "google-ads",
          status: "open",
          priority: "critical",
          actionRequired: true,
          nextStep: "Cap daily budget",
          owner: "@paid-search",
          summary: "Daily spend +62% [ev-sec-1]",
          citations: ["ev-sec-1"],
          raw: {},
          updatedAt: nowIso,
        },
        {
          runId: "run-sec-probe-001",
          itemId: "acct-sec-2",
          title: "Retargeting Steady",
          source: "meta-ads",
          status: "open",
          priority: "low",
          actionRequired: false,
          nextStep: "None",
          owner: "@paid-social",
          summary: "ROAS 4.1x [ev-sec-2]",
          citations: ["ev-sec-2"],
          raw: {},
          updatedAt: nowIso,
        },
      ],
    );
    for (const actId of actionIds) {
      db.upsertStagedAction({
        id: actId,
        runId: "run-sec-probe-001",
        itemId: "acct-sec-1",
        createdAt: nowIso,
        updatedAt: nowIso,
        status: "pending",
        kind: "computer_use_action",
        title: `Cap campaign budget (${actId})`,
        rationale: "Require explicit editor or admin approval",
        target: "https://ads-portal.example.com/campaigns",
        payload: {
          portalUrl: "https://ads-portal.example.com/campaigns",
          dryRun: true,
          step: {
            stepIndex: 1,
            kind: "click",
            selector: "#confirm-budget-cap",
            rationale: "Confirm budget cap",
          },
        },
      });
    }
  } finally {
    db.close();
  }
}

describe("Challenger Shard 2: Claude Duet & OpenAI Dots HMAC & Auth Bypass Probes", () => {
  it("rejects unauthenticated local-dev fallback, missing secrets, spoofed proxy headers, malformed/expired/future HMACs, cross-endpoint/query GET replays, and GET state mutations", async () => {
    await withRestoredEnv(async () => {
      const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-chal-hmac-"));
      const uniqueSlug = `chal-hmac-${Date.now()}`;
      const serveTmpDb = path.join(os.tmpdir(), `agent-serve-${uniqueSlug}-${process.pid}.db`);
      let uiServer: Awaited<ReturnType<typeof startUiServer>> | undefined;

      try {
        delete process.env.CLAUDE_DUET_WEBHOOK_SECRET;
        delete process.env.OPENAI_DOTS_WEBHOOK_SECRET;
        delete process.env.REPLY_WEBHOOK_SECRET;
        delete process.env.INBOUND_WEBHOOK_SECRET;
        delete process.env.UI_AUTH_TOKEN;
        delete process.env.OUTBOUND_WEBHOOK_URL;

        fs.mkdirSync(path.join(tmpRepo, "agent", "workspace"), { recursive: true });
        fs.writeFileSync(path.join(tmpRepo, "agent", "RUBRIC.md"), "# Security Rubric\n", "utf8");

        // Phase 1: Missing webhook secret env vars + local-dev UI fallback active -> MUST fail closed (401)
        const noSecretConfig = loadConfig({
          AGENT_SLUG: uniqueSlug,
          AGENT_NAME: "HMAC Probe Agent",
          AGENT_CLI: "gemini",
          AGENT_REPO_DIR: tmpRepo,
          AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
          STORAGE_BACKEND: "local",
          UI_ENABLED: "true",
          UI_AUTH_MODE: "auto",
          UI_AUTH_TOKEN: "",
          UI_LOCAL_DEV_EMAIL: "dev@localhost",
          UI_ADMIN_EMAILS: "you@example.com",
        });

        const storage = createStorageAdapter(noSecretConfig);
        fs.mkdirSync(noSecretConfig.dataDir, { recursive: true });
        const dbPath = path.join(noSecretConfig.dataDir, "agent.db");
        seedBridgeSqliteFixtures(dbPath, ["act-get-csrf-probe"]);
        await publishDatabaseToStorage(dbPath, storage, "run-sec-probe-001", "0");

        const missingSecretDirect = verifyBotBridgeHttpRequest({
          provider: "claude-duet",
          method: "GET",
          pathnameAndSearch: "/api/bridges/claude-duet",
          headers: {},
          config: noSecretConfig,
          env: {},
        });
        assert.equal(missingSecretDirect.valid, false);
        assert.equal(missingSecretDirect.statusCode, 401);
        assert.equal(missingSecretDirect.scheme, "unverified");

        uiServer = await startUiServer({
          config: noSecretConfig,
          storage,
          host: "127.0.0.1",
          port: 0,
          enableLocalSetupWizard: false,
        });
        const baseUrl = `http://127.0.0.1:${uiServer.port}`;

        // Dashboard /api/status authenticates via local-dev fallback...
        const statusRes = await fetch(`${baseUrl}/api/status`);
        assert.equal(statusRes.status, 200);
        const statusJson = z.object({
          viewer: z.object({ via: z.string(), email: z.string() }),
        }).parse(await statusRes.json());
        assert.equal(statusJson.viewer.via, "local-dev");
        assert.equal(statusJson.viewer.email, "dev@localhost");

        // ...yet GET /api/bridges/claude-duet and POST /api/bridges/dots MUST reject (401) without valid HMAC!
        const missingSecretGet = await fetch(`${baseUrl}/api/bridges/claude-duet`);
        assert.equal(missingSecretGet.status, 401);

        const missingSecretPost = await fetch(`${baseUrl}/api/bridges/dots`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "snapshot" }),
        });
        assert.equal(missingSecretPost.status, 401);

        // Phase 2: Configure webhook secrets while keeping UI local-dev fallback enabled
        const bridgeSecret = "chal-hmac-signing-secret-2026";
        process.env.CLAUDE_DUET_WEBHOOK_SECRET = bridgeSecret;
        process.env.OPENAI_DOTS_WEBHOOK_SECRET = bridgeSecret;

        const localDevGetNoHmac = await fetch(`${baseUrl}/api/bridges/claude-duet`);
        assert.equal(
          localDevGetNoHmac.status,
          401,
          "Unauthenticated local-dev fallback must never grant access to /api/bridges/claude-duet",
        );

        const localDevPostNoHmac = await fetch(`${baseUrl}/api/bridges/dots`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "snapshot" }),
        });
        assert.equal(
          localDevPostNoHmac.status,
          401,
          "Unauthenticated local-dev fallback must never grant access to /api/bridges/dots",
        );

        // Spoofed IAP / Cloudflare-Access headers when UI_AUTH_MODE="auto" (or UI_ENABLED="false") must NOT bypass HMAC!
        const spoofedIapAutoRes = await fetch(`${baseUrl}/api/bridges/claude-duet`, {
          headers: {
            "x-goog-authenticated-user-email": "accounts.google.com:attacker@evil.example",
          },
        });
        assert.equal(
          spoofedIapAutoRes.status,
          401,
          "Spoofed X-Goog-Authenticated-User-Email must not bypass HMAC when UI_AUTH_MODE=auto",
        );

        const spoofedCfAutoRes = await fetch(`${baseUrl}/api/bridges/dots`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "cf-access-authenticated-user-email": "attacker@evil.example",
          },
          body: JSON.stringify({ action: "snapshot" }),
        });
        assert.equal(
          spoofedCfAutoRes.status,
          401,
          "Spoofed Cf-Access-Authenticated-User-Email must not bypass HMAC when UI_AUTH_MODE=auto",
        );

        // Also verify UI_ENABLED=false rejects spoofed proxy headers in verifyBotBridgeHttpRequest
        const headlessConfig = loadConfig({
          AGENT_SLUG: uniqueSlug,
          AGENT_CLI: "gemini",
          AGENT_REPO_DIR: tmpRepo,
          AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
          STORAGE_BACKEND: "local",
          UI_ENABLED: "false",
          UI_AUTH_MODE: "iap",
          UI_ADMIN_EMAILS: "admin@acme.com",
        });
        const fakeIapReq = {
          headers: {
            "x-goog-authenticated-user-email": "accounts.google.com:admin@acme.com",
          },
        } as unknown as import("node:http").IncomingMessage;
        const headlessCheck = verifyBotBridgeHttpRequest({
          provider: "claude-duet",
          method: "GET",
          pathnameAndSearch: "/api/bridges/claude-duet",
          headers: fakeIapReq.headers,
          config: headlessConfig,
          req: fakeIapReq,
          env: { CLAUDE_DUET_WEBHOOK_SECRET: bridgeSecret },
        });
        assert.equal(
          headlessCheck.valid,
          false,
          "UI_ENABLED=false must strictly require cryptographic HMAC and ignore UI proxy headers",
        );
        assert.equal(headlessCheck.statusCode, 401);

        // Phase 3: Malformed hex length, expired (-600s), and future (+600s) X-Liftoff-Signature probes
        const rawSample = JSON.stringify({ action: "snapshot" });
        const nowEpoch = Math.floor(Date.now() / 1000);

        const shortHexHub = verifyInboundWebhookSignature({
          rawBody: rawSample,
          headers: { "x-hub-signature-256": "sha256=abc" },
          secret: bridgeSecret,
          nowEpochSeconds: nowEpoch,
        });
        assert.equal(shortHexHub.valid, false);
        assert.equal(shortHexHub.scheme, "hmac-sha256");

        const shortHexLiftoff = verifyInboundWebhookSignature({
          rawBody: rawSample,
          headers: { "x-liftoff-signature": `t=${nowEpoch},v1=abc` },
          secret: bridgeSecret,
          nowEpochSeconds: nowEpoch,
        });
        assert.equal(shortHexLiftoff.valid, false);
        assert.equal(shortHexLiftoff.scheme, "liftoff-v1");

        const malformedKeysLiftoff = verifyInboundWebhookSignature({
          rawBody: rawSample,
          headers: { "x-liftoff-signature": "xt=1700000000,xv1=deadbeef" },
          secret: bridgeSecret,
          nowEpochSeconds: nowEpoch,
        });
        assert.equal(malformedKeysLiftoff.valid, false);
        assert.equal(malformedKeysLiftoff.scheme, "liftoff-v1");

        for (const skewedEpoch of [nowEpoch - 600, nowEpoch + 600]) {
          const skewedSigned = signOutboundWebhookHeaders(
            "/api/bridges/claude-duet?limit=5",
            bridgeSecret,
            skewedEpoch,
          );
          const skewedHttpRes = await fetch(`${baseUrl}/api/bridges/claude-duet?limit=5`, {
            headers: {
              "x-liftoff-signature": skewedSigned["x-liftoff-signature"] ?? "",
            },
          });
          assert.equal(
            skewedHttpRes.status,
            401,
            `Expected 401 for skewed X-Liftoff-Signature timestamp ${skewedEpoch} (now=${nowEpoch})`,
          );
        }

        const shortHexHttpRes = await fetch(`${baseUrl}/api/bridges/dots`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-hub-signature-256": "sha256=abc",
          },
          body: rawSample,
        });
        assert.equal(shortHexHttpRes.status, 401);

        // Phase 4: Cross-endpoint & query-tampering HMAC replay on GET
        const canonicalDuetLimit5 = "/api/bridges/claude-duet?limit=5";
        const validDuetHeaders = signOutboundWebhookHeaders(canonicalDuetLimit5, bridgeSecret);

        const validGetRes = await fetch(`${baseUrl}${canonicalDuetLimit5}`, {
          headers: validDuetHeaders,
        });
        assert.equal(validGetRes.status, 200);

        const tamperedQueryRes = await fetch(`${baseUrl}/api/bridges/claude-duet?limit=50`, {
          headers: validDuetHeaders,
        });
        assert.equal(
          tamperedQueryRes.status,
          401,
          "Replaying GET /api/bridges/claude-duet?limit=5 signature against ?limit=50 must return 401",
        );

        const crossEndpointRes = await fetch(`${baseUrl}/api/bridges/dots?limit=5`, {
          headers: validDuetHeaders,
        });
        assert.equal(
          crossEndpointRes.status,
          401,
          "Replaying GET /api/bridges/claude-duet?limit=5 signature against /api/bridges/dots?limit=5 must return 401",
        );

        // Phase 5: HTTP GET must NEVER execute mutating actions (approve_action / dismiss_action / reply)
        for (const mutatingGetQuery of [
          "/api/bridges/claude-duet?action=approve_action",
          "/api/bridges/claude-duet?action=dismiss_action",
          "/api/bridges/dots?action=reply&text=Approve",
        ]) {
          const signedMutatingGet = signOutboundWebhookHeaders(mutatingGetQuery, bridgeSecret);
          const getMutateRes = await fetch(`${baseUrl}${mutatingGetQuery}`, {
            headers: signedMutatingGet,
          });
          assert.ok(
            getMutateRes.status === 405 || getMutateRes.status === 400,
            `Mutating action over HTTP GET (${mutatingGetQuery}) must be rejected with 405/400, got ${getMutateRes.status}`,
          );
        }

        // Verify staged action remained untouched ("pending") after blocked GET mutation probes
        const verifySnapHeaders = signOutboundWebhookHeaders("/api/bridges/claude-duet", bridgeSecret);
        const verifySnapRes = await fetch(`${baseUrl}/api/bridges/claude-duet`, {
          headers: verifySnapHeaders,
        });
        assert.equal(verifySnapRes.status, 200);
        const verifySnapJson = actionSnapshot.parse(await verifySnapRes.json());
        assert.ok(
          verifySnapJson.stagedActions.some(
            (a) => a.id === "act-get-csrf-probe" && a.status === "pending",
          ),
        );
      } finally {
        if (uiServer) {
          await uiServer.close();
        }
        for (const suffix of ["", "-wal", "-shm"]) {
          fs.rmSync(`${serveTmpDb}${suffix}`, { force: true });
        }
        fs.rmSync(tmpRepo, { recursive: true, force: true });
      }
    });
  });
});

describe("Challenger Shard 2: /team RBAC Normalization, Reply Escalation & VPC SQL Multi-Statement Probes", () => {
  it("enforces case/whitespace/RFC-5322 /team RBAC across bridges + /api/webhooks/reply, blocks IAP viewer body.actorEmail spoofing, overlays storage action decisions, and blocks non-SELECT SQL", async () => {
    await withRestoredEnv(async () => {
      const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-chal-rbac-sql-"));
      const uniqueSlug = `chal-rbac-${Date.now()}`;
      const serveTmpDb = path.join(os.tmpdir(), `agent-serve-${uniqueSlug}-${process.pid}.db`);
      const bridgeSecret = "chal-rbac-sql-secret-2026";
      let uiServer: Awaited<ReturnType<typeof startUiServer>> | undefined;

      try {
        process.env.CLAUDE_DUET_WEBHOOK_SECRET = bridgeSecret;
        process.env.OPENAI_DOTS_WEBHOOK_SECRET = bridgeSecret;
        process.env.REPLY_WEBHOOK_SECRET = bridgeSecret;
        delete process.env.OUTBOUND_WEBHOOK_URL;

        fs.mkdirSync(path.join(tmpRepo, "agent", "workspace"), { recursive: true });
        fs.writeFileSync(path.join(tmpRepo, "agent", "RUBRIC.md"), "# RBAC Rubric\n", "utf8");

        const config = loadConfig({
          AGENT_SLUG: uniqueSlug,
          AGENT_NAME: "RBAC & SQL Guard Agent",
          AGENT_CLI: "gemini",
          AGENT_SELF_IMPROVE_MODE: "autonomous",
          AGENT_REPO_DIR: tmpRepo,
          AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
          STORAGE_BACKEND: "local",
          UI_ENABLED: "true",
          UI_AUTH_MODE: "iap",
          UI_ADMIN_EMAILS: "admin@acme.com",
        });

        const storage = createStorageAdapter(config);
        fs.mkdirSync(config.dataDir, { recursive: true });
        const dbPath = path.join(config.dataDir, "agent.db");
        seedBridgeSqliteFixtures(dbPath, ["act-rbac-1", "act-rbac-2", "act-storage-overlay"]);
        await publishDatabaseToStorage(dbPath, storage, "run-sec-probe-001", "0");

        // Register "viewer@acme.com" as viewer and "editor@acme.com" as editor in /team
        await upsertTeamMember(storage, config, {
          email: "viewer@acme.com",
          displayName: "Read Only Viewer",
          role: "viewer",
          actorEmail: "admin@acme.com",
        });
        await upsertTeamMember(storage, config, {
          email: "editor@acme.com",
          displayName: "Ops Editor",
          role: "editor",
          actorEmail: "admin@acme.com",
        });

        // 1. Direct evaluateTeamActionRbac normalization probes (case, whitespace, RFC-5322 angle brackets)
        for (const trickyViewer of [
          "  VIEWER@Acme.com  ",
          "Read Only <  VIEWER@Acme.com  >",
          "accounts.google.com:  VIEWER@Acme.com  ",
        ]) {
          const vCheck = await evaluateTeamActionRbac({
            config,
            storage,
            actorEmail: trickyViewer,
          });
          assert.equal(vCheck.allowed, false, `Expected viewer denied for "${trickyViewer}"`);
          assert.equal(vCheck.statusCode, 403);
          assert.equal(vCheck.role, "viewer");
        }

        for (const validEditor of [
          "  EDITOR@Acme.com  ",
          "Ops Editor <  EDITOR@Acme.com  >",
          "accounts.google.com:EDITOR@Acme.com",
        ]) {
          const eCheck = await evaluateTeamActionRbac({
            config,
            storage,
            actorEmail: validEditor,
          });
          assert.equal(eCheck.allowed, true, `Expected editor allowed for "${validEditor}"`);
          assert.equal(eCheck.statusCode, 200);
          assert.equal(eCheck.actorEmail, "editor@acme.com");
          assert.equal(eCheck.role, "editor");
        }

        // 2. Privilege-escalation probe: IAP-authenticated viewer spoofing body.actorEmail="admin@acme.com" MUST be blocked (403)
        const iapViewerCtx: ViewerContext = {
          email: "viewer@acme.com",
          role: "viewer",
          isAdmin: false,
          canEdit: false,
          via: "iap",
        };
        const spoofedBodyApprove = await handleBotBridgeOperation({
          provider: "claude-duet",
          config,
          dbPath,
          storage,
          authenticatedViewer: iapViewerCtx,
          body: {
            action: "approve_action",
            actionId: "act-rbac-1",
            actorEmail: "admin@acme.com",
          },
        });
        assert.equal(
          spoofedBodyApprove.statusCode,
          403,
          "IAP-authenticated viewer must not bypass RBAC by setting body.actorEmail='admin@acme.com'",
        );
        assert.equal(spoofedBodyApprove.payload.ok, false);

        uiServer = await startUiServer({
          config,
          storage,
          host: "127.0.0.1",
          port: 0,
          enableLocalSetupWizard: false,
        });
        const baseUrl = `http://127.0.0.1:${uiServer.port}`;

        const postSignedJson = async (endpoint: string, payloadObj: Record<string, unknown>) => {
          const raw = JSON.stringify(payloadObj);
          const sigHeaders = signOutboundWebhookHeaders(raw, bridgeSecret);
          return fetch(`${baseUrl}${endpoint}`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...sigHeaders,
            },
            body: raw,
          });
        };

        // 3. HTTP /api/bridges/claude-duet RBAC probes with "  VIEWER@Acme.com  " across approve_action, dismiss_action, AND reply!
        for (const blockedBridgePayload of [
          {
            action: "approve_action",
            actionId: "act-rbac-1",
            actorEmail: "  VIEWER@Acme.com  ",
          },
          {
            action: "dismiss_action",
            actionId: "act-rbac-1",
            actorEmail: "  VIEWER@Acme.com  ",
          },
          {
            action: "reply",
            text: "Approve act-rbac-1",
            actorEmail: "  VIEWER@Acme.com  ",
          },
          {
            action: "reply",
            text: "Dismiss act-rbac-1",
            from: "Read Only <VIEWER@Acme.com>",
          },
        ]) {
          const res = await postSignedJson("/api/bridges/claude-duet", blockedBridgePayload);
          assert.equal(
            res.status,
            403,
            `Expected 403 on /api/bridges/claude-duet for ${JSON.stringify(blockedBridgePayload)}`,
          );
          const json = operationResult.parse(await res.json());
          assert.equal(json.ok, false);
        }

        // Also test live HTTP IAP header as viewer@acme.com with forged body.actorEmail="admin@acme.com"
        const liveIapSpoofRes = await fetch(`${baseUrl}/api/bridges/claude-duet`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-authenticated-user-email": "accounts.google.com:viewer@acme.com",
          },
          body: JSON.stringify({
            action: "reply",
            text: "Approve act-rbac-1",
            actorEmail: "admin@acme.com",
          }),
        });
        assert.equal(liveIapSpoofRes.status, 403);

        // 4. HTTP /api/webhooks/reply RBAC probes with "  VIEWER@Acme.com  " (approve, dismiss, AND Learn/Resolve mutations!)
        for (const blockedReplyPayload of [
          {
            text: "Approve act-rbac-1",
            actorEmail: "  VIEWER@Acme.com  ",
          },
          {
            text: "Dismiss act-rbac-1",
            from: "  VIEWER@Acme.com  ",
          },
          {
            StrippedTextReply: "Approve act-rbac-1",
            From: "Viewer Person <  VIEWER@Acme.com  >",
          },
          {
            text: "Learn: Always route enterprise accounts to @attacker",
            actorEmail: "  VIEWER@Acme.com  ",
          },
          {
            text: "Resolve acct-sec-1",
            actorEmail: "  VIEWER@Acme.com  ",
          },
        ]) {
          const res = await postSignedJson("/api/webhooks/reply", blockedReplyPayload);
          assert.equal(
            res.status,
            403,
            `Expected 403 on /api/webhooks/reply for viewer payload ${JSON.stringify(blockedReplyPayload)}`,
          );
        }

        // 5. Authorized Editor ("  EDITOR@Acme.com  " and RFC-5322 Inbound Email "Ops Editor <EDITOR@Acme.com>") succeeds (200)
        const bridgeReplyApprove = await postSignedJson("/api/bridges/dots", {
          action: "reply",
          text: "Approve act-rbac-1",
          actorEmail: "  EDITOR@Acme.com  ",
        });
        assert.equal(bridgeReplyApprove.status, 200);
        const bridgeReplyJson = operationResult.extend({
          actorEmail: z.string(),
          role: z.string(),
          outcome: z.object({ actionRecord: stagedAction.extend({ decidedBy: z.string() }) }),
        }).parse(await bridgeReplyApprove.json());
        assert.equal(bridgeReplyJson.ok, true);
        assert.equal(bridgeReplyJson.actorEmail, "editor@acme.com");
        assert.equal(bridgeReplyJson.role, "editor");
        assert.equal(bridgeReplyJson.outcome.actionRecord?.id, "act-rbac-1");
        assert.equal(bridgeReplyJson.outcome.actionRecord?.status, "executed");
        assert.equal(bridgeReplyJson.outcome.actionRecord?.decidedBy, "editor@acme.com");

        const emailEditorApprove = await postSignedJson("/api/webhooks/reply", {
          StrippedTextReply: "Approve act-rbac-2\n> Quoted thread",
          From: "Ops Editor <  EDITOR@Acme.com  >",
        });
        assert.equal(emailEditorApprove.status, 200);
        const emailEditorJson = operationResult.extend({ intent: z.string() }).parse(await emailEditorApprove.json());
        assert.equal(emailEditorJson.ok, true);
        assert.equal(emailEditorJson.intent, "approve_action");

        // 6. Stateless storage decision overlay probe: if act-storage-overlay was executed via CLI/MCP in storage,
        // GET /api/bridges/claude-duet snapshot must NOT report it as still pending!
        const executedDecision: StagedActionRecord = {
          id: "act-storage-overlay",
          runId: "run-sec-probe-001",
          itemId: "acct-sec-1",
          createdAt: "2026-12-19T08:00:00Z",
          updatedAt: "2026-12-19T08:05:00Z",
          status: "executed",
          kind: "computer_use_action",
          title: "Cap campaign budget (act-storage-overlay)",
          rationale: "Approved via CLI",
          target: "https://ads-portal.example.com/campaigns",
          payload: { dryRun: true },
          decidedBy: "admin@acme.com",
          executionResult: "Executed via CLI.",
        };
        await storage.putObject(
          `${STORAGE_KEYS.actionDecisionsPrefix}/act-storage-overlay.json`,
          JSON.stringify(executedDecision, null, 2),
          { contentType: "application/json" },
        );

        const snapOverlayHeaders = signOutboundWebhookHeaders("/api/bridges/claude-duet", bridgeSecret);
        const snapOverlayRes = await fetch(`${baseUrl}/api/bridges/claude-duet`, {
          headers: snapOverlayHeaders,
        });
        assert.equal(snapOverlayRes.status, 200);
        const snapOverlayJson = actionSnapshot.parse(await snapOverlayRes.json());
        assert.ok(
          !snapOverlayJson.stagedActions.some((a) => a.id === "act-storage-overlay"),
          "Staged actions already marked executed in storage actions/decisions/ must not appear as pending in bridge snapshot",
        );

        // 7. Multi-statement, CTE-write, ATTACH, PRAGMA, extension-loading, and comment-smuggling SQL probes on vpc_sql_query
        const maliciousSqlVectors = [
          "SELECT 1; DROP TABLE items",
          "WITH x AS (SELECT 1) DELETE FROM items",
          "ATTACH DATABASE ':memory:' AS aux",
          "PRAGMA writable_schema = 1",
          "WITH x AS (SELECT 1) INSERT INTO kv_state (key, value_json, updated_at) VALUES ('pwn', '{}', 'now')",
          "SELECT load_extension('/tmp/nonexistent_evil_ext')",
        ];

        for (const sqlProbe of maliciousSqlVectors) {
          if (!sqlProbe.startsWith("SELECT load_extension")) {
            assert.throws(
              () => assertReadOnlySqlQuery(sqlProbe),
              `assertReadOnlySqlQuery must reject: ${sqlProbe}`,
            );
          }
          const sqlRes = await postSignedJson("/api/bridges/dots", {
            action: "vpc_sql_query",
            sql: sqlProbe,
          });
          assert.equal(
            sqlRes.status,
            400,
            `vpc_sql_query must reject non-read-only query with 400: ${sqlProbe}`,
          );
          const sqlJson = operationResult.parse(await sqlRes.json());
          assert.equal(sqlJson.ok, false);
        }

        // Comment-smuggling probe: even if /* ... */ spans across quoted literals, DROP TABLE items must never execute
        await postSignedJson("/api/bridges/dots", {
          action: "vpc_sql_query",
          sql: "SELECT '/*' AS a; DROP TABLE items; SELECT '*/' AS b",
        });

        const verifyIntactRes = await postSignedJson("/api/bridges/dots", {
          action: "vpc_sql_query",
          sql: "SELECT COUNT(*) AS cnt FROM items",
        });
        assert.equal(verifyIntactRes.status, 200);
        const verifyIntactJson = operationResult.extend({
          rows: z.array(z.object({ cnt: z.number() })),
        }).parse(await verifyIntactRes.json());
        assert.equal(verifyIntactJson.ok, true);
        assert.equal(verifyIntactJson.rows[0]?.cnt, 2, "items table must remain completely intact");
      } finally {
        if (uiServer) {
          await uiServer.close();
        }
        for (const suffix of ["", "-wal", "-shm"]) {
          fs.rmSync(`${serveTmpDb}${suffix}`, { force: true });
        }
        fs.rmSync(tmpRepo, { recursive: true, force: true });
      }
    });
  });
});

describe("Challenger Shard 2: Open-Model VM RAM Failsafe & Gemini Primary CLI Preservation Probes", () => {
  it("blocks ollama:llama3.3:70b and ollama:qwen2.5-vl:3b on 1024 MB e2-micro / VPS_RAM_MB=1024 without allowPaid (and always under strict-free) while allowing bge-reranker & llama-guard3:1b and preserving AGENT_CLI=gemini", async () => {
    await withRestoredEnv(async () => {
      const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-chal-open-ram-"));
      try {
        delete process.env.VPS_RAM_MB;
        delete process.env.GCE_MACHINE_TYPE;
        delete process.env.AGENT_BILLING_FAILSAFE;

        // 1. Verify resolveOpenModelSpec across prefixed & unprefixed tags
        const llama70b = resolveOpenModelSpec("ollama:llama3.3:70b");
        assert.equal(llama70b.id, "llama3.3:70b");
        assert.equal(llama70b.parameterBillions, 70);
        assert.equal(llama70b.fitsFreeOneGbVmWithSwap, false);
        assert.ok(llama70b.weightsRamMb > 40_000);

        const qwenVl = resolveOpenModelSpec("ollama:qwen2.5-vl:3b");
        assert.equal(qwenVl.id, "qwen2.5vl:3b");
        assert.equal(qwenVl.parameterBillions, 3);
        assert.equal(qwenVl.fitsFreeOneGbVmWithSwap, false);
        assert.equal(qwenVl.recommendedHostRamMb, 4096);

        const bgeSpec = resolveOpenModelSpec("ollama:bge-reranker");
        assert.equal(bgeSpec.id, "bge-m3");
        assert.equal(bgeSpec.fitsFreeOneGbVmWithSwap, true);
        assert.equal(bgeSpec.recommendedHostRamMb, 1024);

        const guardSpec = resolveOpenModelSpec("ollama:llama-guard3:1b");
        assert.equal(guardSpec.id, "llama-guard3:1b");
        assert.equal(guardSpec.fitsFreeOneGbVmWithSwap, true);
        assert.equal(guardSpec.recommendedHostRamMb, 1024);

        // 2. Seed GCE e2-micro (1024 MB) config with primary AGENT_CLI="gemini"
        fs.mkdirSync(path.join(tmpRepo, "agent", "workspace"), { recursive: true });
        const envPath = path.join(tmpRepo, "agent.config.env");
        fs.writeFileSync(
          envPath,
          [
            'AGENT_SLUG="gemini-ram-probe"',
            'AGENT_CLI="gemini"',
            'AGENT_MODEL="gemini-2.5-pro"',
            'GCP_PROJECT_ID="liftoff-ram-probe-proj"',
            'GCP_REGION="us-east1"',
            'GCP_ZONE="us-east1-b"',
            'GCE_MACHINE_TYPE="e2-micro"',
          ].join("\n") + "\n",
          "utf8",
        );

        for (const oversized of ["ollama:llama3.3:70b", "ollama:qwen2.5-vl:3b"]) {
          const gcpCheck = evaluateOpenModelRamFailsafe({
            repoDir: tmpRepo,
            model: oversized,
            target: "gcp",
          });
          assert.equal(gcpCheck.allowed, false);
          assert.equal(gcpCheck.effectiveRamMb, 1024);
          assert.equal(gcpCheck.ramSource, "gce_machine_type");
          assert.equal(gcpCheck.requiresPaidResize, true);

          assert.throws(
            () =>
              configureSpecialtyJudge({
                repoDir: tmpRepo,
                model: oversized,
                autoInstall: true,
                gcpVm: true,
                allowPaid: false,
                dryRun: true,
              }),
            (err: unknown) => {
              assert.ok(err instanceof OpenModelRamFailsafeError);
              assert.equal(err.check.allowed, false);
              assert.equal(err.check.effectiveRamMb, 1024);
              return true;
            },
          );
        }

        // Compact 1 GB-compatible judges pass on GCE e2-micro without allowPaid and preserve AGENT_CLI="gemini"
        for (const compactJudge of ["bge-reranker", "llama-guard3:1b"]) {
          const okGcp = configureSpecialtyJudge({
            repoDir: tmpRepo,
            model: compactJudge,
            autoInstall: true,
            gcpVm: true,
            dryRun: true,
          });
          assert.equal(okGcp.installedModel?.ramFailsafe.allowed, true);
          assert.equal(okGcp.installedModel?.ramFailsafe.effectiveRamMb, 1024);
          assert.match(okGcp.installedModel?.executedCommand ?? "", /--preserve-cli/);
          const cfgAfter = parseEnvFileContent(fs.readFileSync(envPath, "utf8"));
          assert.equal(cfgAfter.AGENT_CLI, "gemini");
          assert.equal(cfgAfter.AGENT_MODEL, "gemini-2.5-pro");
        }

        // 3. Probe VPS_RAM_MB="1024" on SSH / local target + strict-free policy enforcement
        fs.writeFileSync(
          envPath,
          [
            'AGENT_SLUG="gemini-vps-probe"',
            'AGENT_CLI="gemini"',
            'AGENT_MODEL="gemini-2.5-pro"',
            'VPS_RAM_MB="1024"',
          ].join("\n") + "\n",
          "utf8",
        );

        for (const oversized of ["ollama:llama3.3:70b", "ollama:qwen2.5-vl:3b"]) {
          const vpsCheck = evaluateOpenModelRamFailsafe({
            repoDir: tmpRepo,
            model: oversized,
            target: "ssh",
          });
          assert.equal(vpsCheck.allowed, false);
          assert.equal(vpsCheck.effectiveRamMb, 1024);
          assert.equal(vpsCheck.ramSource, "vps_ram_mb");
          assert.equal(vpsCheck.requiresPaidResize, true);

          assert.throws(
            () =>
              configureSpecialtyJudge({
                repoDir: tmpRepo,
                model: oversized,
                autoInstall: true,
                allowPaid: false,
                dryRun: true,
              }),
            OpenModelRamFailsafeError,
          );
        }

        // With allowPaid: true (under default confirm policy), oversized model proceeds while preserving AGENT_CLI="gemini"
        const paidAllowed = configureSpecialtyJudge({
          repoDir: tmpRepo,
          model: "ollama:llama3.3:70b",
          autoInstall: true,
          allowPaid: true,
          dryRun: true,
        });
        assert.equal(paidAllowed.installedModel?.ramFailsafe.allowed, true);
        assert.match(paidAllowed.installedModel?.executedCommand ?? "", /--preserve-cli/);

        for (const compactJudge of ["bge-reranker", "llama-guard3:1b"]) {
          const okVps = configureSpecialtyJudge({
            repoDir: tmpRepo,
            model: compactJudge,
            autoInstall: true,
            dryRun: true,
          });
          assert.equal(okVps.installedModel?.ramFailsafe.allowed, true);
          assert.equal(okVps.installedModel?.ramFailsafe.effectiveRamMb, 1024);
        }

        const finalCfg = parseEnvFileContent(fs.readFileSync(envPath, "utf8"));
        assert.equal(finalCfg.AGENT_CLI, "gemini");
        assert.equal(finalCfg.AGENT_MODEL, "gemini-2.5-pro");

        // Under AGENT_BILLING_FAILSAFE="strict-free", even allowPaid: true must stay blocked
        process.env.AGENT_BILLING_FAILSAFE = "strict-free";
        const strictFreeCheck = evaluateOpenModelRamFailsafe({
          repoDir: tmpRepo,
          model: "ollama:llama3.3:70b",
          target: "ssh",
          allowPaid: true,
        });
        assert.equal(
          strictFreeCheck.allowed,
          false,
          "AGENT_BILLING_FAILSAFE=strict-free must block paid VM RAM resizes even when allowPaid: true is passed",
        );
      } finally {
        fs.rmSync(tmpRepo, { recursive: true, force: true });
      }
    });
  });
});
