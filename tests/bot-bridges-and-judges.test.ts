import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { z } from "zod";
import {
  configureBotBridge,
  evaluateTeamActionRbac,
} from "../src/agent/bot-bridges.ts";
import { dispatchConfiguredNotifications } from "../src/agent/connectors.ts";
import { runAgentPipeline } from "../src/agent/pipeline.ts";
import { configureSpecialtyJudge } from "../src/agent/specialty-judges.ts";
import {
  getUniqueTeamClis,
  loadTeamSpec,
  type TeamConfigSpec,
} from "../src/agent/team.ts";
import { MockSubscriptionCliExecutor } from "../src/cli-runner/executor.ts";
import { loadConfig, parseEnvFileContent } from "../src/config.ts";
import {
  OpenModelRamFailsafeError,
  resolveOpenModelSpec,
  upsertAgentOpenModelConfig,
} from "../src/onboarding/open-models.ts";
import {
  signOutboundWebhookHeaders,
  verifyInboundWebhookSignature,
} from "../src/security/webhook-verify.ts";
import { upsertTeamMember } from "../src/server/multiplayer.ts";
import { startUiServer } from "../src/server/serve.ts";
import {
  AgentDatabase,
  type AgentItemRecord,
  publishDatabaseToStorage,
  type RunRecord,
  type StagedActionRecord,
} from "../src/storage/db.ts";
import { createStorageAdapter } from "../src/storage/index.ts";

const operationResult = z.object({ ok: z.boolean() });
const stagedAction = z.object({ id: z.string(), status: z.string() });
const decidedAction = stagedAction.extend({ decidedBy: z.string() });
const bridgeSnapshot = operationResult.extend({
  bridge: z.string(),
  latestRun: z.object({ runId: z.string() }),
  actionRequiredItems: z.array(z.object({ itemId: z.string() })),
  compactedMemory: z.string(),
  activeLearnedRules: z.array(z.object({ id: z.string() })),
  stagedActions: z.array(stagedAction),
  failover: z.object({
    activeTarget: z.string(),
    fallbackChain: z.array(z.string()),
    crossVendorReady: z.boolean(),
  }),
});

const ENV_KEYS_TO_GUARD = [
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
  "EMERGENCY_LOCKDOWN",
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
  "DOTS_OUTBOUND_HMAC_SECRET",
  "OUTBOUND_WEBHOOK_URL",
  "ALLOW_PRIVATE_NETWORK_SOURCES",
  "BLOCK_LOOPBACK_URLS",
  "AGENT_ALLOWED_EGRESS_HOSTS",
] as const;

async function withRestoredEnv(fn: () => Promise<void> | void): Promise<void> {
  const snapshot = new Map<string, string | undefined>();
  for (const key of ENV_KEYS_TO_GUARD) {
    snapshot.set(key, process.env[key]);
  }
  try {
    await fn();
  } finally {
    for (const [key, val] of snapshot.entries()) {
      if (val === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = val;
      }
    }
  }
}

describe("Specialty Judges, Open-Model VM RAM Failsafe, and Gemini Team Preflight (R3.1)", () => {
  it("resolves specialty open-weight model specs accurately and enforces 1 GB VM RAM failsafe while preserving primary AGENT_CLI", async () => {
    await withRestoredEnv(async () => {
      const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-ram-guard-"));
      try {
        delete process.env.VPS_RAM_MB;
        delete process.env.AGENT_BILLING_FAILSAFE;

        // 1. Open-model catalog resolution + alias mapping + ollama: prefix stripping
        const bgeAlias = resolveOpenModelSpec("bge-reranker");
        const bgeDirect = resolveOpenModelSpec("bge-m3");
        assert.equal(bgeAlias.id, "bge-m3");
        assert.equal(bgeDirect.id, "bge-m3");
        assert.equal(bgeAlias.fitsFreeOneGbVmWithSwap, true);
        assert.equal(bgeAlias.recommendedHostRamMb, 1024);

        const llamaGuard = resolveOpenModelSpec("llama-guard3:1b");
        assert.equal(llamaGuard.id, "llama-guard3:1b");
        assert.equal(llamaGuard.fitsFreeOneGbVmWithSwap, true);
        assert.equal(llamaGuard.recommendedHostRamMb, 1024);

        const shieldGemma = resolveOpenModelSpec("shieldgemma:2b");
        assert.equal(shieldGemma.id, "shieldgemma:2b");
        assert.equal(shieldGemma.fitsFreeOneGbVmWithSwap, false);
        assert.equal(shieldGemma.recommendedHostRamMb, 2048);

        const qwenVl = resolveOpenModelSpec("qwen2.5-vl:3b");
        assert.equal(qwenVl.id, "qwen2.5vl:3b");
        assert.equal(qwenVl.fitsFreeOneGbVmWithSwap, false);
        assert.equal(qwenVl.recommendedHostRamMb, 4096);

        const mistralPrefixed = resolveOpenModelSpec("ollama:mistral:7b");
        assert.equal(mistralPrefixed.id, "mistral:7b");
        assert.equal(mistralPrefixed.parameterBillions, 7);
        assert.equal(mistralPrefixed.fitsFreeOneGbVmWithSwap, false);

        // 2. Seed primary Gemini agent config and verify auxiliary judge install preserves AGENT_CLI="gemini"
        fs.mkdirSync(path.join(tmpRepo, "agent", "workspace"), { recursive: true });
        const envPath = path.join(tmpRepo, "agent.config.env");
        fs.writeFileSync(
          envPath,
          [
            'AGENT_SLUG="gemini-primary"',
            'AGENT_CLI="gemini"',
            'AGENT_MODEL="gemini-2.5-pro"',
          ].join("\n") + "\n",
          "utf8",
        );

        const allowedOnOneGb = configureSpecialtyJudge({
          repoDir: tmpRepo,
          model: "llama-guard3:1b",
          threshold: 0.8,
          autoInstall: true,
          wireAsTeamJudge: true,
          hostRamMbOverride: 1024,
          dryRun: true,
        });
        assert.equal(allowedOnOneGb.installedModel?.model.id, "llama-guard3:1b");
        assert.equal(allowedOnOneGb.installedModel?.ramFailsafe.allowed, true);
        assert.match(allowedOnOneGb.installedModel?.executedCommand ?? "", /--preserve-cli/);

        // Also verify upsertAgentOpenModelConfig with preservePrimaryCli: true never overwrites AGENT_CLI/AGENT_MODEL
        upsertAgentOpenModelConfig(tmpRepo, "llama-guard3:1b", { preservePrimaryCli: true });
        const afterCompactInstall = parseEnvFileContent(fs.readFileSync(envPath, "utf8"));
        assert.equal(afterCompactInstall.AGENT_CLI, "gemini");
        assert.equal(afterCompactInstall.AGENT_MODEL, "gemini-2.5-pro");
        assert.equal(afterCompactInstall.OLLAMA_HOST, "http://127.0.0.1:11434");

        // 3. Oversized qwen2.5-vl:3b on 1024 MB VM throws OpenModelRamFailsafeError until allowPaid: true
        assert.throws(
          () =>
            configureSpecialtyJudge({
              repoDir: tmpRepo,
              model: "qwen2.5-vl:3b",
              autoInstall: true,
              hostRamMbOverride: 1024,
              allowPaid: false,
              dryRun: true,
            }),
          (err: unknown) => {
            assert.ok(err instanceof OpenModelRamFailsafeError);
            assert.equal(err.check.allowed, false);
            assert.equal(err.check.requiresPaidResize, true);
            assert.equal(err.check.effectiveRamMb, 1024);
            assert.equal(err.check.model.id, "qwen2.5vl:3b");
            assert.ok(err.check.remediation.length >= 2);
            return true;
          },
        );

        const approvedPaid = configureSpecialtyJudge({
          repoDir: tmpRepo,
          model: "qwen2.5-vl:3b",
          autoInstall: true,
          hostRamMbOverride: 1024,
          allowPaid: true,
          dryRun: true,
        });
        assert.equal(approvedPaid.installedModel?.model.id, "qwen2.5vl:3b");
        assert.equal(approvedPaid.installedModel?.ramFailsafe.allowed, true);
        assert.match(approvedPaid.installedModel?.executedCommand ?? "", /--preserve-cli/);
        const afterPaidApproval = parseEnvFileContent(fs.readFileSync(envPath, "utf8"));
        assert.equal(afterPaidApproval.AGENT_CLI, "gemini");
        assert.equal(afterPaidApproval.AGENT_JUDGE_MODEL, "qwen2.5-vl:3b");
      } finally {
        fs.rmSync(tmpRepo, { recursive: true, force: true });
      }
    });
  });

  it("skips reviewer CLI auth preflight for HTTP specialty judges (gemini-decision-2 & jev) and records pipeline judge metrics", async () => {
    await withRestoredEnv(async () => {
      const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-pipe-judge-"));
      try {
        fs.mkdirSync(path.join(tmpRepo, "agent", "workspace"), { recursive: true });
        fs.writeFileSync(
          path.join(tmpRepo, "agent", "RUBRIC.md"),
          "# Ops Judge Rubric\nRequire valid [ev-...] citations.\n",
          "utf8",
        );
        fs.writeFileSync(
          path.join(tmpRepo, "agent", "sample-signals.json"),
          JSON.stringify([
            {
              id: "sig-judge-1",
              title: "Search Campaign Pacing Check",
              source: "google-ads",
              status: "open",
              updatedAt: "2026-12-19T06:00:00Z",
              evidence: [
                {
                  id: "ev-j1",
                  timestamp: "2026-12-19T06:00:00Z",
                  author: "ads",
                  text: "Brand campaign ROAS steady at 3.9x.",
                },
              ],
            },
          ]),
          "utf8",
        );

        configureSpecialtyJudge({
          repoDir: tmpRepo,
          model: "gemini-decision-2",
          threshold: 0.8,
          wireAsTeamJudge: true,
          dryRun: true,
        });

        const geminiConfig = loadConfig({
          AGENT_SLUG: "gemini-judged",
          AGENT_CLI: "gemini",
          AGENT_MODE: "team",
          AGENT_JUDGE_MODEL: "gemini-decision-2",
          AGENT_JUDGE_THRESHOLD: "0.8",
          AGENT_REPO_DIR: tmpRepo,
          AGENT_SIGNALS_FILE: "agent/sample-signals.json",
          AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
          STORAGE_BACKEND: "none",
        });

        const wiredSpec = loadTeamSpec(tmpRepo);
        assert.equal(wiredSpec.reviewer.cli, "inherit");
        assert.equal(wiredSpec.reviewer.model, "gemini-decision-2");
        assert.deepEqual(getUniqueTeamClis(geminiConfig, wiredSpec), ["gemini"]);

        // Even if reviewer.cli had a stale "claude" entry, HTTP gemini-decision-2 and jev skip reviewer CLI auth preflight
        for (const httpJudgeModel of ["gemini-decision-2", "jev"]) {
          const customSpec: TeamConfigSpec = {
            ...wiredSpec,
            reviewer: {
              ...wiredSpec.reviewer,
              cli: "claude",
              model: httpJudgeModel,
            },
          };
          const clis = getUniqueTeamClis(geminiConfig, customSpec);
          assert.deepEqual(
            clis,
            ["gemini"],
            `Expected reviewer CLI preflight skipped for HTTP judge ${httpJudgeModel}`,
          );
        }

        // Verify pipeline.ts evaluates config.judge.model in dryRun, attaching item.raw.judge & metrics.judgeModel
        const pipeConfig = loadConfig({
          AGENT_SLUG: "pipe-judged",
          AGENT_CLI: "mock",
          AGENT_MODE: "pipeline",
          AGENT_JUDGE_MODEL: "gemini-decision-2",
          AGENT_JUDGE_THRESHOLD: "0.8",
          AGENT_REPO_DIR: tmpRepo,
          AGENT_SIGNALS_FILE: "agent/sample-signals.json",
          AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
          STORAGE_BACKEND: "none",
        });

        const runRes = await runAgentPipeline({
          config: pipeConfig,
          executor: new MockSubscriptionCliExecutor(),
          dryRun: true,
          runId: "20261219T070000Z",
        });
        assert.equal(runRes.status, "completed");

        const db = new AgentDatabase(path.join(pipeConfig.dataDir, "agent.db"), { readOnly: true });
        try {
          const recordedRun = db.getRun("20261219T070000Z");
          assert.ok(recordedRun);
          assert.equal(recordedRun.metrics.judgeModel, "gemini-decision-2");
          assert.equal(typeof recordedRun.metrics.judgePassCount, "number");

          const recordedItems = db.queryItems({ runId: "20261219T070000Z" });
          assert.equal(recordedItems.length, 1);
          const judgeMeta = recordedItems[0]?.raw.judge as {
            model?: string;
            provider?: string;
            outputTokens?: number;
          };
          assert.ok(judgeMeta);
          assert.equal(judgeMeta.model, "gemini-decision-2");
          assert.equal(judgeMeta.provider, "google-decisions");
          assert.equal(judgeMeta.outputTokens, 0);
        } finally {
          db.close();
        }
      } finally {
        fs.rmSync(tmpRepo, { recursive: true, force: true });
      }
    });
  });
});

describe("Claude Duet & OpenAI Dots Bidirectional Signed Bridges, VPC/SQL Guard & /team RBAC (R3.4)", () => {
  it("writes .mcp.json + connectors.json bridge entries and verifies X-Hub-Signature-256 & replay-protected X-Liftoff-Signature", () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-bridge-cfg-"));
    try {
      const wsDir = path.join(tmpRepo, "agent", "workspace");
      fs.mkdirSync(wsDir, { recursive: true });
      fs.writeFileSync(
        path.join(tmpRepo, "agent.config.env"),
        'AGENT_CLI="claude"\nAGENT_FALLBACK_CLIS="codex,gemini"\n',
        "utf8",
      );

      const duetCfg = configureBotBridge(tmpRepo, wsDir, "claude-duet", {
        targetUrl: "https://duet-hook.example.com/liftoff/events",
        webhookSecret: "bridge-shared-hmac-secret-99",
      });
      const dotsCfg = configureBotBridge(tmpRepo, wsDir, "dots", {
        targetUrl: "https://dots-hook.example.com/liftoff/events",
        webhookSecret: "bridge-shared-hmac-secret-99",
      });

      assert.equal(duetCfg.endpointPath, "/api/bridges/claude-duet");
      assert.equal(dotsCfg.endpointPath, "/api/bridges/dots");
      assert.equal(duetCfg.failover.crossVendorReady, true);
      assert.deepEqual(duetCfg.failover.fallbackChain, ["codex", "gemini"]);

      const mcpJson = JSON.parse(fs.readFileSync(duetCfg.mcpJsonPath, "utf8")) as {
        mcpServers: Record<string, unknown>;
      };
      assert.ok(mcpJson.mcpServers["claude-duet"]);
      assert.ok(mcpJson.mcpServers.dots);

      const connectorsJson = JSON.parse(
        fs.readFileSync(duetCfg.connectorsFilePath, "utf8"),
      ) as {
        mcpServers: string[];
        sources: Array<Record<string, unknown>>;
        notifications: Array<Record<string, unknown>>;
      };
      assert.ok(connectorsJson.mcpServers.includes("claude-duet"));
      assert.ok(connectorsJson.mcpServers.includes("dots"));
      assert.ok(
        connectorsJson.sources.some(
          (s) => s.id === "claude-duet" && s.type === "inbound-webhook" && s.secretEnvVar === "REPLY_WEBHOOK_SECRET",
        ),
      );
      assert.ok(
        connectorsJson.sources.some(
          (s) => s.id === "dots" && s.type === "inbound-webhook" && s.secretEnvVar === "REPLY_WEBHOOK_SECRET",
        ),
      );
      assert.ok(
        connectorsJson.notifications.some(
          (n) =>
            n.id === "claude-duet-outbound" &&
            n.type === "webhook" &&
            n.bridgeClient === "claude-duet" &&
            n.hmacSecretEnvVar === "REPLY_WEBHOOK_SECRET",
        ),
      );
      assert.ok(
        connectorsJson.notifications.some(
          (n) =>
            n.id === "dots-outbound" &&
            n.type === "webhook" &&
            n.bridgeClient === "dots" &&
            n.hmacSecretEnvVar === "REPLY_WEBHOOK_SECRET",
        ),
      );

      // Verify signOutboundWebhookHeaders + verifyInboundWebhookSignature + replay tolerance window
      const body = JSON.stringify({ event: "briefing_ready", runId: "run-42" });
      const secret = "bridge-shared-hmac-secret-99";
      const epoch = 1_735_000_000;
      const signed = signOutboundWebhookHeaders(body, secret, epoch);
      assert.match(signed["x-hub-signature-256"] ?? "", /^sha256=[a-f0-9]{64}$/);
      assert.match(signed["x-liftoff-signature"] ?? "", /^t=1735000000,v1=[a-f0-9]{64}$/);

      const hubCheck = verifyInboundWebhookSignature({
        rawBody: body,
        headers: { "x-hub-signature-256": signed["x-hub-signature-256"] },
        secret,
      });
      assert.equal(hubCheck.valid, true);
      assert.equal(hubCheck.scheme, "hmac-sha256");

      const liftoffFresh = verifyInboundWebhookSignature({
        rawBody: body,
        headers: { "x-liftoff-signature": signed["x-liftoff-signature"] },
        secret,
        nowEpochSeconds: epoch + 120,
        toleranceSeconds: 300,
      });
      assert.equal(liftoffFresh.valid, true);
      assert.equal(liftoffFresh.scheme, "liftoff-v1");

      const liftoffReplayed = verifyInboundWebhookSignature({
        rawBody: body,
        headers: { "x-liftoff-signature": signed["x-liftoff-signature"] },
        secret,
        nowEpochSeconds: epoch + 305,
        toleranceSeconds: 300,
      });
      assert.equal(liftoffReplayed.valid, false);
      assert.equal(liftoffReplayed.scheme, "liftoff-v1");
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it("serves signed GET/POST /api/bridges/claude-duet and /api/bridges/dots with read-only SQL guard and placeholder-safe /team RBAC", async () => {
    await withRestoredEnv(async () => {
      const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-bridge-http-"));
      const uniqueSlug = `bridge-http-${Date.now()}`;
      const serveTmpDb = path.join(os.tmpdir(), `agent-serve-${uniqueSlug}-${process.pid}.db`);
      const bridgeSecret = "hmac-bridge-live-secret-2026";
      let uiServer: Awaited<ReturnType<typeof startUiServer>> | undefined;

      try {
        process.env.CLAUDE_DUET_WEBHOOK_SECRET = bridgeSecret;
        process.env.OPENAI_DOTS_WEBHOOK_SECRET = bridgeSecret;
        process.env.REPLY_WEBHOOK_SECRET = bridgeSecret;
        delete process.env.OUTBOUND_WEBHOOK_URL;

        fs.mkdirSync(path.join(tmpRepo, "agent", "workspace"), { recursive: true });
        fs.writeFileSync(path.join(tmpRepo, "agent", "RUBRIC.md"), "# Bridge Rubric\n", "utf8");

        const config = loadConfig({
          AGENT_SLUG: uniqueSlug,
          AGENT_NAME: "Executive Ops Agent",
          AGENT_CLI: "claude",
          AGENT_FALLBACK_CLIS: "codex,gemini",
          AGENT_QUOTA_POLICY: "automatic",
          AGENT_REPO_DIR: tmpRepo,
          AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
          STORAGE_BACKEND: "local",
          UI_ENABLED: "true",
          UI_AUTH_MODE: "token",
          UI_AUTH_TOKEN: "ui-operator-bearer-token-12345",
          UI_ADMIN_EMAILS: "you@example.com",
        });

        const storage = createStorageAdapter(config);
        fs.mkdirSync(config.dataDir, { recursive: true });
        const dbPath = path.join(config.dataDir, "agent.db");

        // Seed SQLite run, items, memory, learned rule, and two pending staged actions
        const seedDb = new AgentDatabase(dbPath);
        try {
          const nowIso = "2026-12-19T07:30:00Z";
          seedDb.recordRun(
            {
              runId: "run-bridge-001",
              startedAt: nowIso,
              finishedAt: nowIso,
              status: "completed",
              cli: "claude",
              mode: "pipeline",
              itemsTotal: 2,
              itemsActionRequired: 1,
              summaryMarkdown: "1 urgent account escalation ready for Duet/Dots review.",
              metrics: { cacheHits: 0, evaluatedCount: 2 },
              data: {},
            },
            [
              {
                runId: "run-bridge-001",
                itemId: "acct-401",
                title: "Enterprise Seat Drop Alert",
                source: "sql-poll",
                status: "open",
                priority: "critical",
                actionRequired: true,
                nextStep: "Approve CSM outreach",
                owner: "@csm-lead",
                summary: "Active seats dropped 38% [ev-401]",
                citations: ["ev-401"],
                raw: {},
                updatedAt: nowIso,
              },
              {
                runId: "run-bridge-001",
                itemId: "acct-402",
                title: "Steady Expansion Account",
                source: "sql-poll",
                status: "open",
                priority: "low",
                actionRequired: false,
                nextStep: "None",
                owner: "@csm-ops",
                summary: "Healthy seat usage [ev-402]",
                citations: ["ev-402"],
                raw: {},
                updatedAt: nowIso,
              },
            ],
          );
          seedDb.setCompactedMemorySummary("Prior week: 2 renewals closed cleanly.");
          seedDb.upsertLearnedRule({
            id: "rule-bridge-1",
            createdAt: nowIso,
            updatedAt: nowIso,
            status: "active",
            source: "operator",
            ruleText: "Always escalate >30% enterprise seat drops to @csm-lead.",
            rationale: "Retention guardrail",
            approvedBy: "editor@acme.com",
          });
          for (const actId of ["act-single-op", "act-team-rbac"]) {
            seedDb.upsertStagedAction({
              id: actId,
              runId: "run-bridge-001",
              itemId: "acct-401",
              createdAt: nowIso,
              updatedAt: nowIso,
              status: "pending",
              kind: "computer_use_action",
              title: `Approve portal outreach (${actId})`,
              rationale: "Stage outreach for approval",
              target: "https://portal.example.com/csm",
              payload: {
                portalUrl: "https://portal.example.com/csm",
                dryRun: true,
                step: {
                  stepIndex: 1,
                  kind: "click",
                  selector: "#send-csm-note",
                  rationale: "Confirm CSM note",
                },
              },
            });
          }
        } finally {
          seedDb.close();
        }

        await publishDatabaseToStorage(dbPath, storage, "run-bridge-001", "0");

        uiServer = await startUiServer({
          config,
          storage,
          host: "127.0.0.1",
          port: 0,
          enableLocalSetupWizard: false,
        });
        const baseUrl = `http://127.0.0.1:${uiServer.port}`;

        // 1. Unauthenticated, bad HMAC, and expired/replayed X-Liftoff-Signature all return 401
        const unauthRes = await fetch(`${baseUrl}/api/bridges/claude-duet`);
        assert.equal(unauthRes.status, 401);

        const badHmacRes = await fetch(`${baseUrl}/api/bridges/dots`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-hub-signature-256": `sha256=${"0".repeat(64)}`,
          },
          body: JSON.stringify({ action: "snapshot" }),
        });
        assert.equal(badHmacRes.status, 401);

        const expiredPath = "/api/bridges/claude-duet?limit=5";
        const expiredSec = Math.floor(Date.now() / 1000) - 900;
        const expiredHeaders = signOutboundWebhookHeaders(expiredPath, bridgeSecret, expiredSec);
        const replayedRes = await fetch(`${baseUrl}${expiredPath}`, {
          headers: { "x-liftoff-signature": expiredHeaders["x-liftoff-signature"]! },
        });
        assert.equal(replayedRes.status, 401);

        // 2. Valid signed GET /api/bridges/claude-duet?limit=5 (signing canonical "${pathname}${search}") -> 200
        const getCanonical = "/api/bridges/claude-duet?limit=5";
        const getHeaders = signOutboundWebhookHeaders(getCanonical, bridgeSecret);
        const snapRes = await fetch(`${baseUrl}${getCanonical}`, {
          headers: getHeaders,
        });
        assert.equal(snapRes.status, 200);
        const snapJson = bridgeSnapshot.parse(await snapRes.json());
        assert.equal(snapJson.ok, true);
        assert.equal(snapJson.bridge, "claude-duet");
        assert.equal(snapJson.latestRun.runId, "run-bridge-001");
        assert.equal(snapJson.actionRequiredItems.length, 1);
        assert.equal(snapJson.actionRequiredItems[0]?.itemId, "acct-401");
        assert.ok(snapJson.compactedMemory.includes("2 renewals closed"));
        assert.equal(snapJson.activeLearnedRules.length, 1);
        assert.equal(snapJson.stagedActions.length, 2);
        assert.equal(snapJson.failover.activeTarget, "claude");
        assert.deepEqual(snapJson.failover.fallbackChain, ["codex", "gemini"]);
        assert.equal(snapJson.failover.crossVendorReady, true);

        // Replaying the exact GET signature against a different query string fails with 401
        const crossQueryReplay = await fetch(`${baseUrl}/api/bridges/claude-duet?limit=50`, {
          headers: getHeaders,
        });
        assert.equal(crossQueryReplay.status, 401);

        // 3. Valid signed POST /api/bridges/dots with action: "vpc_sql_query" (SELECT allowed; DROP/INSERT rejected)
        const postSigned = async (
          endpoint: "/api/bridges/claude-duet" | "/api/bridges/dots",
          payloadObj: Record<string, unknown>,
        ) => {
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

        const sqlSelectRes = await postSigned("/api/bridges/dots", {
          action: "vpc_sql_query",
          sql: "SELECT item_id, priority FROM items ORDER BY item_id LIMIT 5",
        });
        assert.equal(sqlSelectRes.status, 200);
        const sqlSelectJson = operationResult.extend({
          engine: z.string(),
          rowCount: z.number(),
          rows: z.array(z.object({ item_id: z.string() })),
        }).parse(await sqlSelectRes.json());
        assert.equal(sqlSelectJson.ok, true);
        assert.equal(sqlSelectJson.engine, "sqlite");
        assert.equal(sqlSelectJson.rowCount, 2);
        assert.equal(sqlSelectJson.rows[0]?.item_id, "acct-401");

        for (const mutatingSql of [
          "DROP TABLE items",
          "INSERT INTO kv_state (key, value_json, updated_at) VALUES ('bad', '{}', 'now')",
        ]) {
          const badSqlRes = await postSigned("/api/bridges/dots", {
            action: "vpc_sql_query",
            sql: mutatingSql,
          });
          assert.ok(
            badSqlRes.status === 400 || badSqlRes.status === 403,
            `Expected 400/403 for mutating SQL "${mutatingSql}", got ${badSqlRes.status}`,
          );
          const badSqlJson = operationResult.parse(await badSqlRes.json());
          assert.equal(badSqlJson.ok, false);
        }

        // 4. Multi-user /team RBAC on action: "approve_action"
        // 4a. Template placeholder "you@example.com" is ignored when no real /team members exist
        const placeholderRbac = await evaluateTeamActionRbac({
          config,
          storage,
          actorEmail: "",
        });
        assert.equal(placeholderRbac.hasConfiguredTeamRoster, false);
        assert.equal(placeholderRbac.allowed, true);

        const singleOpApprove = await postSigned("/api/bridges/claude-duet", {
          action: "approve_action",
          actionId: "act-single-op",
        });
        assert.equal(singleOpApprove.status, 200);
        const singleOpJson = operationResult.extend({ action: stagedAction }).parse(await singleOpApprove.json());
        assert.equal(singleOpJson.ok, true);
        assert.equal(singleOpJson.action.status, "executed");

        // 4b. Add a "viewer" (viewer@acme.com) and an "editor" (editor@acme.com) to /team
        await upsertTeamMember(storage, config, {
          email: "viewer@acme.com",
          displayName: "Read Only Viewer",
          role: "viewer",
          actorEmail: "admin@acme.com",
        });
        await upsertTeamMember(storage, config, {
          email: "editor@acme.com",
          displayName: "Growth Editor",
          role: "editor",
          actorEmail: "admin@acme.com",
        });

        const missingActorRes = await postSigned("/api/bridges/claude-duet", {
          action: "approve_action",
          actionId: "act-team-rbac",
        });
        assert.equal(missingActorRes.status, 403);

        const viewerApproveRes = await postSigned("/api/bridges/claude-duet", {
          action: "approve_action",
          actionId: "act-team-rbac",
          actorEmail: "viewer@acme.com",
        });
        assert.equal(viewerApproveRes.status, 403);
        const viewerJson = operationResult.extend({ role: z.string() }).parse(await viewerApproveRes.json());
        assert.equal(viewerJson.ok, false);
        assert.equal(viewerJson.role, "viewer");

        const editorApproveRes = await postSigned("/api/bridges/claude-duet", {
          action: "approve_action",
          actionId: "act-team-rbac",
          actorEmail: "editor@acme.com",
        });
        assert.equal(editorApproveRes.status, 200);
        const editorJson = operationResult.extend({
          role: z.string(),
          action: decidedAction,
        }).parse(await editorApproveRes.json());
        assert.equal(editorJson.ok, true);
        assert.equal(editorJson.role, "editor");
        assert.equal(editorJson.action.id, "act-team-rbac");
        assert.equal(editorJson.action.status, "executed");
        assert.equal(editorJson.action.decidedBy, "editor@acme.com");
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

  it("dispatches HMAC-signed outbound claude-duet & dots webhook notifications with scrubbed pending stagedActions", async () => {
    await withRestoredEnv(async () => {
      const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-bridge-outbound-"));
      const received: Array<{
        pathname: string;
        headers: http.IncomingHttpHeaders;
        rawBody: string;
      }> = [];

      const sinkServer = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          received.push({
            pathname: new URL(req.url ?? "/", "http://127.0.0.1").pathname,
            headers: req.headers,
            rawBody: Buffer.concat(chunks).toString("utf8"),
          });
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        });
      });

      await new Promise<void>((resolve, reject) => {
        sinkServer.once("error", reject);
        sinkServer.listen(0, "127.0.0.1", () => resolve());
      });

      try {
        delete process.env.CLAUDE_DUET_WEBHOOK_SECRET;
        delete process.env.OPENAI_DOTS_WEBHOOK_SECRET;
        delete process.env.REPLY_WEBHOOK_SECRET;
        delete process.env.INBOUND_WEBHOOK_SECRET;
        delete process.env.INBOUND_WEBHOOK_SECRET_REPLY;
        delete process.env.BLOCK_LOOPBACK_URLS;
        delete process.env.AGENT_ALLOWED_EGRESS_HOSTS;
        delete process.env.OUTBOUND_WEBHOOK_URL;

        const sinkAddr = sinkServer.address() as AddressInfo;
        const sinkBase = `http://127.0.0.1:${sinkAddr.port}`;
        const duetSecret = "duet-outbound-secrets-file-hmac-2026";
        const dotsSecret = "dots-outbound-custom-env-hmac-2026";
        const leakedApiKey = "sk-proj-OutboundStagedSecret0123456789abcdef";
        process.env.DOTS_OUTBOUND_HMAC_SECRET = dotsSecret;

        const wsDir = path.join(tmpRepo, "agent", "workspace");
        fs.mkdirSync(wsDir, { recursive: true });

        // Configure claude-duet sink (secret persisted in .secrets.env while process.env is unset)
        // and dots sink (explicit hmacSecretEnvVar = "DOTS_OUTBOUND_HMAC_SECRET")
        configureBotBridge(tmpRepo, wsDir, "claude-duet", {
          targetUrl: `${sinkBase}/hooks/claude-duet`,
          webhookSecret: duetSecret,
        });
        configureBotBridge(tmpRepo, wsDir, "dots", {
          targetUrl: `${sinkBase}/hooks/dots`,
          secretEnvVar: "DOTS_OUTBOUND_HMAC_SECRET",
        });

        const config = loadConfig({
          AGENT_SLUG: "outbound-bridge-notify",
          AGENT_NAME: "Outbound Bridge Agent",
          AGENT_CLI: "claude",
          AGENT_REPO_DIR: tmpRepo,
          AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
          STORAGE_BACKEND: "none",
        });
        fs.mkdirSync(config.dataDir, { recursive: true });
        const dbPath = path.join(config.dataDir, "agent.db");

        const nowIso = "2026-12-19T09:00:00Z";
        const sampleRun: RunRecord = {
          runId: "run-outbound-001",
          startedAt: nowIso,
          finishedAt: nowIso,
          status: "completed",
          cli: "claude",
          mode: "pipeline",
          itemsTotal: 1,
          itemsActionRequired: 1,
          summaryMarkdown: "1 urgent spend alert staged for operator review.",
          metrics: { cacheHits: 0, evaluatedCount: 1 },
          data: {},
        };
        const sampleItem: AgentItemRecord = {
          runId: "run-outbound-001",
          itemId: "acct-out-1",
          title: "Daily Spend Pacing Alert",
          source: "google-ads",
          status: "open",
          priority: "high",
          actionRequired: true,
          nextStep: "Approve daily cap adjustment",
          owner: "@paid-media",
          summary: "Campaign spend +44% above baseline [ev-out-1]",
          citations: ["ev-out-1"],
          raw: {},
          updatedAt: nowIso,
        };

        // Seed SQLite with 1 pending action (containing a secret) + 1 already-executed action
        const seedDb = new AgentDatabase(dbPath);
        try {
          seedDb.upsertStagedAction({
            id: "act-pending-outbound",
            runId: "run-outbound-001",
            itemId: "acct-out-1",
            createdAt: nowIso,
            updatedAt: nowIso,
            status: "pending",
            kind: "computer_use_action",
            title: "Cap daily campaign budget",
            rationale: `Confirm cap update (${leakedApiKey})`,
            target: `https://portal.example.com/ads?api_key=${leakedApiKey}`,
            payload: {
              portalUrl: `https://portal.example.com/ads?api_key=${leakedApiKey}`,
              debugToken: leakedApiKey,
              dryRun: true,
            },
          });
          seedDb.upsertStagedAction({
            id: "act-already-executed",
            runId: "run-outbound-001",
            itemId: "acct-out-1",
            createdAt: nowIso,
            updatedAt: nowIso,
            status: "executed",
            kind: "computer_use_action",
            title: "Prior executed action",
            rationale: "Already handled",
            target: "https://portal.example.com/ads",
            payload: { dryRun: true },
          });
        } finally {
          seedDb.close();
        }

        // 1. Dispatch using automatic SQLite pending stagedActions lookup
        const sentFromDb = await dispatchConfiguredNotifications({
          config,
          run: sampleRun,
          items: [sampleItem],
        });
        assert.equal(sentFromDb, 2);
        assert.equal(received.length, 2);

        const duetReq = received.find((r) => r.pathname === "/hooks/claude-duet");
        const dotsReq = received.find((r) => r.pathname === "/hooks/dots");
        assert.ok(duetReq, "Expected outbound POST to /hooks/claude-duet");
        assert.ok(dotsReq, "Expected outbound POST to /hooks/dots");

        for (const [reqEntry, expectedSecret, wrongSecret, expectedBridge] of [
          [duetReq, duetSecret, dotsSecret, "claude-duet"],
          [dotsReq, dotsSecret, duetSecret, "dots"],
        ] as const) {
          assert.match(String(reqEntry.headers["x-hub-signature-256"] ?? ""), /^sha256=[a-f0-9]{64}$/);
          assert.match(
            String(reqEntry.headers["x-liftoff-signature"] ?? ""),
            /^t=\d+,v1=[a-f0-9]{64}$/,
          );

          const hubVerify = verifyInboundWebhookSignature({
            rawBody: reqEntry.rawBody,
            headers: { "x-hub-signature-256": reqEntry.headers["x-hub-signature-256"] },
            secret: expectedSecret,
          });
          assert.equal(hubVerify.valid, true);
          assert.equal(hubVerify.scheme, "hmac-sha256");

          const liftoffVerify = verifyInboundWebhookSignature({
            rawBody: reqEntry.rawBody,
            headers: { "x-liftoff-signature": reqEntry.headers["x-liftoff-signature"] },
            secret: expectedSecret,
          });
          assert.equal(liftoffVerify.valid, true);
          assert.equal(liftoffVerify.scheme, "liftoff-v1");

          const wrongSecretVerify = verifyInboundWebhookSignature({
            rawBody: reqEntry.rawBody,
            headers: reqEntry.headers,
            secret: wrongSecret,
          });
          assert.equal(wrongSecretVerify.valid, false);

          assert.equal(reqEntry.rawBody.includes(leakedApiKey), false);
          const parsedBody = JSON.parse(reqEntry.rawBody) as {
            bridgeClient: string;
            stagedActionsCount: number;
            stagedActions: Array<{ id: string; status: string }>;
          };
          assert.equal(parsedBody.bridgeClient, expectedBridge);
          assert.equal(parsedBody.stagedActionsCount, 1);
          assert.equal(parsedBody.stagedActions.length, 1);
          assert.equal(parsedBody.stagedActions[0]?.id, "act-pending-outbound");
          assert.equal(parsedBody.stagedActions[0]?.status, "pending");
        }

        // 2. Dispatch with explicit in-memory unredacted stagedActions to verify outbound scrubJsonValue
        received.length = 0;
        const explicitUnredacted: StagedActionRecord[] = [
          {
            id: "act-inline-tainted",
            runId: "run-outbound-001",
            itemId: "acct-out-1",
            createdAt: nowIso,
            updatedAt: nowIso,
            status: "pending",
            kind: "webhook_post",
            title: `Webhook post (${leakedApiKey})`,
            rationale: `Contains raw key ${leakedApiKey}`,
            target: `https://hooks.example.com/notify?token=${leakedApiKey}`,
            payload: { bearer: `Bearer ${leakedApiKey}` },
          },
        ];
        const sentExplicit = await dispatchConfiguredNotifications({
          config,
          run: { ...sampleRun, runId: "run-outbound-002" },
          items: [{ ...sampleItem, runId: "run-outbound-002" }],
          stagedActions: explicitUnredacted.map((action) => ({ ...action, runId: "run-outbound-002" })),
        });
        assert.equal(sentExplicit, 2);
        assert.equal(received.length, 2);
        for (const reqEntry of received) {
          assert.equal(
            reqEntry.rawBody.includes(leakedApiKey),
            false,
            "dispatchConfiguredNotifications must scrub secrets from explicit stagedActions before signing & sending",
          );
          assert.match(reqEntry.rawBody, /\[REDACTED/);
        }
      } finally {
        await new Promise<void>((resolve) => sinkServer.close(() => resolve()));
        fs.rmSync(tmpRepo, { recursive: true, force: true });
      }
    });
  });

  it("resolves REPLY_WEBHOOK_SECRET from .secrets.env in config.repoDir on POST /api/webhooks/reply when process.env is unset", async () => {
    await withRestoredEnv(async () => {
      const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-reply-secrets-env-"));
      const uniqueSlug = `reply-sec-${Date.now()}`;
      const serveTmpDb = path.join(os.tmpdir(), `agent-serve-${uniqueSlug}-${process.pid}.db`);
      const fileOnlyReplySecret = "secrets-env-only-reply-hmac-2026";
      let uiServer: Awaited<ReturnType<typeof startUiServer>> | undefined;

      try {
        delete process.env.REPLY_WEBHOOK_SECRET;
        delete process.env.INBOUND_WEBHOOK_SECRET;
        delete process.env.INBOUND_WEBHOOK_SECRET_REPLY;
        delete process.env.CLAUDE_DUET_WEBHOOK_SECRET;
        delete process.env.OPENAI_DOTS_WEBHOOK_SECRET;
        delete process.env.AGENT_LOCKDOWN;
        delete process.env.EMERGENCY_LOCKDOWN;
        delete process.env.OUTBOUND_WEBHOOK_URL;

        fs.mkdirSync(path.join(tmpRepo, "agent", "workspace"), { recursive: true });
        fs.writeFileSync(path.join(tmpRepo, "agent", "RUBRIC.md"), "# Reply Secrets Rubric\n", "utf8");
        fs.writeFileSync(
          path.join(tmpRepo, ".secrets.env"),
          `REPLY_WEBHOOK_SECRET="${fileOnlyReplySecret}"\n`,
          { encoding: "utf8", mode: 0o600 },
        );

        assert.equal(process.env.REPLY_WEBHOOK_SECRET, undefined);

        const config = loadConfig({
          AGENT_SLUG: uniqueSlug,
          AGENT_NAME: "Reply Secrets Env Agent",
          AGENT_CLI: "claude",
          AGENT_REPO_DIR: tmpRepo,
          AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
          STORAGE_BACKEND: "local",
          UI_ENABLED: "true",
          UI_AUTH_MODE: "token",
          UI_AUTH_TOKEN: "ui-token-reply-secrets-test",
          UI_ADMIN_EMAILS: "ops@acme.com",
        });

        const storage = createStorageAdapter(config);
        fs.mkdirSync(config.dataDir, { recursive: true });
        const dbPath = path.join(config.dataDir, "agent.db");

        const seedDb = new AgentDatabase(dbPath);
        try {
          const nowIso = "2026-12-19T09:15:00Z";
          seedDb.recordRun(
            {
              runId: "run-reply-secrets-001",
              startedAt: nowIso,
              finishedAt: nowIso,
              status: "completed",
              cli: "claude",
              mode: "pipeline",
              itemsTotal: 1,
              itemsActionRequired: 1,
              summaryMarkdown: "Pending action awaiting signed reply.",
              metrics: {},
              data: {},
            },
            [
              {
                runId: "run-reply-secrets-001",
                itemId: "item-reply-sec-1",
                title: "Staged Portal Action",
                source: "slack",
                status: "open",
                priority: "high",
                actionRequired: true,
                nextStep: "Approve staged action",
                owner: "ops@acme.com",
                summary: "Awaiting operator reply [ev-rs-1]",
                citations: ["ev-rs-1"],
                raw: {},
                updatedAt: nowIso,
              },
            ],
          );
          seedDb.upsertStagedAction({
            id: "act-secrets-env-approve",
            runId: "run-reply-secrets-001",
            itemId: "item-reply-sec-1",
            createdAt: nowIso,
            updatedAt: nowIso,
            status: "pending",
            kind: "computer_use_action",
            title: "Approve portal budget guard",
            rationale: "Verify .secrets.env HMAC verification on /api/webhooks/reply",
            target: "https://portal.example.com/campaigns",
            payload: {
              portalUrl: "https://portal.example.com/campaigns",
              dryRun: true,
            },
          });
        } finally {
          seedDb.close();
        }

        await publishDatabaseToStorage(dbPath, storage, "run-reply-secrets-001", "0");

        uiServer = await startUiServer({
          config,
          storage,
          host: "127.0.0.1",
          port: 0,
          enableLocalSetupWizard: false,
        });
        const baseUrl = `http://127.0.0.1:${uiServer.port}`;

        const replyBody = JSON.stringify({
          text: "Approve act-secrets-env-approve",
          actorEmail: "ops@acme.com",
        });

        // Unsigned and wrong-secret requests must fail closed (401)
        const unsignedRes = await fetch(`${baseUrl}/api/webhooks/reply`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: replyBody,
        });
        assert.equal(unsignedRes.status, 401);

        const wrongSigHeaders = signOutboundWebhookHeaders(replyBody, "wrong-secret-value");
        const wrongSecretRes = await fetch(`${baseUrl}/api/webhooks/reply`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...wrongSigHeaders,
          },
          body: replyBody,
        });
        assert.equal(wrongSecretRes.status, 401);

        // Request signed with REPLY_WEBHOOK_SECRET from config.repoDir/.secrets.env succeeds (200)
        assert.equal(process.env.REPLY_WEBHOOK_SECRET, undefined);
        const validSigHeaders = signOutboundWebhookHeaders(replyBody, fileOnlyReplySecret);
        const okRes = await fetch(`${baseUrl}/api/webhooks/reply`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...validSigHeaders,
          },
          body: replyBody,
        });
        assert.equal(okRes.status, 200);
        const okJson = operationResult.extend({
          intent: z.string(),
          actionRecord: decidedAction,
        }).parse(await okRes.json());
        assert.equal(okJson.ok, true);
        assert.equal(okJson.intent, "approve_action");
        assert.equal(okJson.actionRecord?.id, "act-secrets-env-approve");
        assert.equal(okJson.actionRecord?.status, "executed");
        assert.equal(okJson.actionRecord?.decidedBy, "ops@acme.com");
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
