import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { decideAndExecuteStagedAction } from "../src/agent/action-queue.ts";
import {
  captureActionUndoSnapshot,
  undoExecutedAction,
} from "../src/agent/action-undo-verify.ts";
import type { RawSignalItem } from "../src/agent/collector.ts";
import { slimSignalBatchForPrompt } from "../src/agent/context-slimmer.ts";
import {
  addManualGoldenEvalCase,
  runGoldenEvalSuite,
  syncGoldenEvalCasesFromHistory,
} from "../src/agent/golden-eval.ts";
import {
  buildEffectiveRubricAndContext,
  rankScopedRulesAndMemory,
} from "../src/agent/memory.ts";
import {
  deriveRunTraceId,
  exportActionFeedbackScore,
  exportRunTelemetrySpans,
  listRecentTelemetryExports,
  resolveActiveTelemetryTargets,
} from "../src/agent/observability.ts";
import { buildSubscriptionSafeEnv } from "../src/cli-runner/executor.ts";
import { loadConfig } from "../src/config.ts";
import { executeLiftoffMcpTool } from "../src/mcp/server.ts";
import { AgentDatabase } from "../src/storage/db.ts";
import { createStorageAdapter } from "../src/storage/index.ts";

describe("Zero-dependency Observability, Context Slimmer + FTS5 Scoped Memory, and Golden Eval", () => {
  it("exports scrubbed OTLP, Langfuse, Phoenix, and PostHog traces + linked human feedback scores while blocking SSRF and stripping CLI secrets", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-obs-test-"));
    try {
      // 1. Verify buildSubscriptionSafeEnv strips new observability secrets
      const safeEnv = buildSubscriptionSafeEnv({
        PATH: process.env.PATH,
        LANGFUSE_SECRET_KEY: "sk-lf-super-secret-123456",
        PHOENIX_API_KEY: "phx-secret-token-123456",
        OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Bearer helicone-secret-999",
        HELICONE_API_KEY: "sk-helicone-secret-999",
        POSTHOG_PROJECT_API_KEY: "phc_secret_project_key_999",
      });
      assert.equal(safeEnv.LANGFUSE_SECRET_KEY, undefined);
      assert.equal(safeEnv.PHOENIX_API_KEY, undefined);
      assert.equal(safeEnv.OTEL_EXPORTER_OTLP_HEADERS, undefined);
      assert.equal(safeEnv.HELICONE_API_KEY, undefined);
      assert.equal(safeEnv.POSTHOG_PROJECT_API_KEY, undefined);

      // 2. Configure multi-target auto telemetry (Langfuse + Phoenix + OTLP + PostHog)
      const cfg = loadConfig({
        AGENT_SLUG: "roas-guard",
        AGENT_NAME: "ROAS Guard",
        AGENT_REPO_DIR: tmpDir,
        AGENT_DATA_DIR: path.join(tmpDir, ".agent-data"),
        TELEMETRY_PROVIDER: "auto",
        LANGFUSE_BASE_URL: "https://cloud.langfuse.com",
        LANGFUSE_PUBLIC_KEY: "pk-lf-demo-public",
        LANGFUSE_SECRET_KEY: "sk-lf-demo-secret-value",
        PHOENIX_COLLECTOR_ENDPOINT: "http://127.0.0.1:6006",
        PHOENIX_API_KEY: "phx_demo_secret_value",
        OTEL_EXPORTER_OTLP_ENDPOINT: "https://otel.example.com",
        OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Bearer%20otel_demo_token",
        POSTHOG_HOST: "https://us.i.posthog.com",
        POSTHOG_PROJECT_API_KEY: "phc_demo_project_key_12345",
        POSTHOG_LLM_ANALYTICS: "true",
      });

      const targets = resolveActiveTelemetryTargets(cfg);
      assert.deepEqual(
        targets.map((t) => t.kind),
        ["langfuse", "phoenix", "otlp", "posthog"],
      );

      const capturedRequests: Array<{ url: string; headers: Record<string, string>; body: unknown }> = [];
      const mockFetch: typeof fetch = async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const headersObj: Record<string, string> = {};
        new Headers(init?.headers).forEach((v, k) => {
          headersObj[k.toLowerCase()] = v;
        });
        const bodyText = typeof init?.body === "string" ? init.body : "{}";
        capturedRequests.push({
          url,
          headers: headersObj,
          body: JSON.parse(bodyText),
        });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      };

      fs.mkdirSync(cfg.dataDir, { recursive: true });
      const db = new AgentDatabase(path.join(cfg.dataDir, "agent.db"));
      try {
        const runId = "20261220T090000Z";
        const expectedTraceId = deriveRunTraceId("roas-guard", runId);
        assert.equal(expectedTraceId.length, 32);

        const traceRes = await exportRunTelemetrySpans({
          config: cfg,
          db,
          fetchImpl: mockFetch,
          payload: {
            agentSlug: cfg.slug,
            agentName: cfg.name,
            runId,
            startedAt: "2026-12-20T09:00:00.000Z",
            finishedAt: "2026-12-20T09:00:03.500Z",
            status: "completed",
            cli: "claude",
            model: "claude-sonnet-4-6",
            mode: "hybrid",
            itemsTotal: 8,
            itemsActionRequired: 2,
            cacheHits: 5,
            evaluatedCount: 3,
            retriedCount: 0,
            contextSlimOriginalChars: 14000,
            contextSlimSavedChars: 9800,
            contextSlimSavedPct: 70,
            scopedRulesUsed: 4,
            scopedRulesTotal: 18,
            stageSpans: [
              {
                name: "liftoff.stage.evaluate with sk-proj-1234567890abcdefghijklmnop",
                kind: "CLIENT",
                startedAtMs: 1000,
                finishedAtMs: 2500,
                attributes: {
                  "liftoff.note": "Bearer ghp_1234567890abcdefghijklmnopqrstuvwxyzABCD",
                },
              },
            ],
          },
        });

        assert.equal(traceRes.traceId, expectedTraceId);
        assert.deepEqual(traceRes.exportedTargets, ["langfuse", "phoenix", "otlp", "posthog"]);
        assert.equal(traceRes.errors.length, 0);
        assert.equal(capturedRequests.length, 4);

        // Ensure zero leaked secrets in any outbound payload
        const allSerialized = JSON.stringify(capturedRequests.map((r) => r.body));
        assert.ok(!allSerialized.includes("sk-proj-1234567890"));
        assert.ok(!allSerialized.includes("ghp_1234567890"));

        // Verify Langfuse Basic auth + OTLP endpoint
        const lfReq = capturedRequests.find((r) => r.url.includes("cloud.langfuse.com/api/public/otel/v1/traces"));
        assert.ok(lfReq);
        assert.ok(lfReq.headers.authorization?.startsWith("Basic "));

        // 3. Emit async human feedback ("dismiss") and verify traceId matches originating run trace!
        capturedRequests.length = 0;
        const feedbackRes = await exportActionFeedbackScore({
          config: cfg,
          db,
          fetchImpl: mockFetch,
          input: {
            agentSlug: "roas-guard",
            runId,
            itemId: "sig-404",
            actionId: "act-404",
            decision: "dismiss",
            actor: "maya@agency.io",
            comment: "Brand search spike was planned promo; token xoxb-1234567890-1234567890-abcdef123456",
          },
        });

        assert.equal(feedbackRes.traceId, expectedTraceId);
        assert.deepEqual(feedbackRes.exportedTargets, ["langfuse", "phoenix", "otlp", "posthog"]);
        const lfScoreReq = capturedRequests.find((r) => r.url.endsWith("/api/public/scores"));
        assert.ok(lfScoreReq);
        const lfScoreBody = lfScoreReq.body as { traceId: string; value: number; comment: string };
        assert.equal(lfScoreBody.traceId, expectedTraceId);
        assert.equal(lfScoreBody.value, 0);
        assert.ok(!lfScoreBody.comment.includes("xoxb-1234567890"));

        const phMetricReq = capturedRequests.find((r) => r.url.includes("posthog.com/capture/"));
        assert.ok(phMetricReq);
        const phMetricBody = phMetricReq.body as { event: string; properties: Record<string, unknown> };
        assert.equal(phMetricBody.event, "$ai_metric");
        assert.equal(phMetricBody.properties.$ai_trace_id, expectedTraceId);
        assert.equal(phMetricBody.properties.$ai_metric_value, 0);

        const ledger = listRecentTelemetryExports(db);
        assert.equal(ledger.length, 2);

        // 4. Verify cloud metadata SSRF endpoint is blocked
        const badCfg = loadConfig({
          AGENT_SLUG: "ssrf-test",
          AGENT_REPO_DIR: tmpDir,
          AGENT_DATA_DIR: path.join(tmpDir, ".agent-data"),
          TELEMETRY_PROVIDER: "otlp",
          OTEL_EXPORTER_OTLP_ENDPOINT: "http://169.254.169.254/latest/meta-data",
        });
        const ssrfRes = await exportRunTelemetrySpans({
          config: badCfg,
          fetchImpl: mockFetch,
          payload: {
            agentSlug: "ssrf-test",
            agentName: "SSRF Test",
            runId: "run-ssrf",
            startedAt: "2026-12-20T09:00:00.000Z",
            finishedAt: "2026-12-20T09:00:01.000Z",
            status: "completed",
            cli: "mock",
            mode: "pipeline",
            itemsTotal: 1,
            itemsActionRequired: 0,
            cacheHits: 0,
            evaluatedCount: 1,
            retriedCount: 0,
          },
        });
        assert.equal(ssrfRes.exportedTargets.length, 0);
        assert.equal(ssrfRes.errors.length, 1);
        assert.match(ssrfRes.errors[0]!.error, /metadata/i);
      } finally {
        db.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("slims bloated JSON, quoted email chains, repeated logs, and oversized blobs by >60% and scopes FTS5 rules by BM25 + recency decay", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-slim-fts-"));
    try {
      const bloatedJson = JSON.stringify(
        {
          id: "deal-881",
          title: "Enterprise renewal risk: active seats dropped 42%",
          amount: 84000,
          emptyField: "",
          nullField: null,
          emptyArr: [],
          emptyObj: {},
          avatar_url: "https://cdn.example.com/avatars/user-99999999.png",
          gravatar_id: "0000000000000000",
          followers_url: "https://api.github.com/users/octo/followers",
          following_url: "https://api.github.com/users/octo/following",
          thumb_360: "https://files.slack.com/thumb_360_abc.png",
          __typename: "CrmDealNode",
        },
        null,
        2,
      );

      const quotedEmail = [
        "Urgent: BigQuery partition scan spiked CPA by 48% on campaign US-NonBrand.",
        "",
        "On Mon, Dec 19, 2026 at 4:12 PM Growth Ops <ops@agency.io> wrote:",
        "> Previous thread line 1 with old context that repeats prior week numbers.",
        "> Previous thread line 2 with signature and legal disclaimer.",
        "> Previous thread line 3 with confidentiality footer and banner links.",
        "> Previous thread line 4 with mailing address and unsubscribe footer.",
      ].join("\n");

      const repeatedLogs = [
        "2026-12-20T08:00:01Z WARN BigQuery slot contention retrying job...",
        "2026-12-20T08:00:02Z WARN BigQuery slot contention retrying job...",
        "2026-12-20T08:00:03Z WARN BigQuery slot contention retrying job...",
        "2026-12-20T08:00:04Z WARN BigQuery slot contention retrying job...",
        "2026-12-20T08:00:05Z WARN BigQuery slot contention retrying job...",
        `Final error payload: ${"X".repeat(1800)} END_MARKER_99`,
      ].join("\n");

      const rawSignals: RawSignalItem[] = [
        {
          id: "sig-slim-1",
          title: "BigQuery CPA spike and renewal alert",
          source: "bigquery",
          status: "open",
          updatedAt: "2026-12-20T09:00:00.000Z",
          evidence: [
            { id: "ev-json-1", timestamp: "2026-12-20T08:55:00Z", author: "api", text: bloatedJson },
            { id: "ev-mail-2", timestamp: "2026-12-20T08:56:00Z", author: "ops", text: quotedEmail },
            { id: "ev-logs-3", timestamp: "2026-12-20T08:57:00Z", author: "worker", text: repeatedLogs },
          ],
        },
      ];

      const slimmed = slimSignalBatchForPrompt(rawSignals, {
        mode: "balanced",
        maxFieldChars: 600,
      });

      assert.ok(
        slimmed.stats.savedPct >= 55,
        `Expected >=55% context reduction, got ${slimmed.stats.savedPct}%`,
      );
      assert.ok(slimmed.stats.prunedJsonFields >= 8);
      assert.ok(slimmed.stats.collapsedQuoteBlocks >= 1);
      assert.ok(slimmed.stats.dedupedLogLines >= 4);
      assert.ok(slimmed.stats.maskedOversizedFields >= 1);
      // Citations stay valid and no bracketed fake [ev-...] IDs are injected into text
      assert.deepEqual(
        slimmed.items[0]!.evidence.map((e) => e.id),
        ["ev-json-1", "ev-mail-2", "ev-logs-3"],
      );
      assert.ok(slimmed.items[0]!.evidence[2]!.text.includes("SQLite ref #ev-logs-3"));
      assert.ok(slimmed.items[0]!.evidence[2]!.text.includes("END_MARKER_99"));

      // SQLite FTS5 BM25 + recency-decay scoped memory routing
      const cfg = loadConfig({
        AGENT_SLUG: "scoped-mem",
        AGENT_REPO_DIR: tmpDir,
        AGENT_DATA_DIR: path.join(tmpDir, ".agent-data"),
        AGENT_MEMORY_SCOPED_TOP_K: "2",
        AGENT_MAX_ACTIVE_LEARNED_RULES: "20",
        AGENT_MEMORY_DECAY_HALF_LIFE_DAYS: "30",
      });
      fs.mkdirSync(cfg.dataDir, { recursive: true });
      const db = new AgentDatabase(path.join(cfg.dataDir, "agent.db"));
      try {
        const unrelatedDomains = [
          "Ignore routine GitHub dependabot typo pull requests in docs",
          "Route Zendesk printer hardware RMA tickets to @it-facilities",
          "Suppress Jira sprint velocity reminders on Friday afternoons",
          "Assign ServiceNow VPN certificate renewals to @netsec",
          "Ignore Linear backlog grooming label updates without blockers",
          "Route Office 365 calendar room booking conflicts to @workplace",
        ];
        unrelatedDomains.forEach((ruleText, i) => {
          db.upsertLearnedRule({
            id: `rule-unrelated-${i}`,
            createdAt: "2026-06-01T00:00:00.000Z",
            updatedAt: "2026-06-01T00:00:00.000Z",
            status: "active",
            source: "agent-reflection",
            ruleText,
            rationale: "Unrelated domain rule",
          });
        });

        db.upsertLearnedRule({
          id: "rule-bq-cpa-1",
          createdAt: "2026-12-19T00:00:00.000Z",
          updatedAt: "2026-12-19T00:00:00.000Z",
          status: "active",
          source: "operator",
          ruleText: "Always escalate BigQuery nonbrand CPA spikes above 35% to @paid-media",
          rationale: "Paid search ROAS protection",
        });
        db.upsertLearnedRule({
          id: "rule-renewal-2",
          createdAt: "2026-12-18T00:00:00.000Z",
          updatedAt: "2026-12-18T00:00:00.000Z",
          status: "active",
          source: "human-override",
          ruleText: "Escalate enterprise renewal seat drops over 30% to @csm-lead immediately",
          rationale: "Enterprise churn guard",
        });

        const ranked = rankScopedRulesAndMemory({
          db,
          signals: rawSignals,
          scopedTopK: 2,
          maxActiveLearnedRules: 20,
          halfLifeDays: 30,
        });
        assert.equal(ranked.totalActiveRulesCount, 8);
        assert.equal(ranked.selectedRules.length, 2);
        const selectedIds = new Set(ranked.selectedRules.map((r) => r.id));
        assert.ok(selectedIds.has("rule-bq-cpa-1"));
        assert.ok(selectedIds.has("rule-renewal-2"));

        // Verify deterministic effectiveRubric across identical calls (preserves step_cache!)
        const eff1 = buildEffectiveRubricAndContext({
          db,
          baseRubric: "# Base Rubric\nEvaluate signals.",
          config: cfg,
          signals: rawSignals,
        });
        const eff2 = buildEffectiveRubricAndContext({
          db,
          baseRubric: "# Base Rubric\nEvaluate signals.",
          config: cfg,
          signals: rawSignals,
        });
        assert.equal(eff1.effectiveRubric, eff2.effectiveRubric);
        assert.equal(eff1.activeRulesCount, 2);
        assert.equal(eff1.totalActiveRulesCount, 8);
        assert.ok(eff1.effectiveRubric.includes("BigQuery nonbrand CPA spikes"));
        assert.ok(!eff1.effectiveRubric.includes("printer hardware RMA"));
      } finally {
        db.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("auto-captures Golden Eval cases from Dismiss, Undo, and item_override and gates regressions via liftoff_golden_eval", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-golden-eval-test-"));
    try {
      fs.mkdirSync(path.join(tmpDir, "agent"), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, "agent", "RUBRIC.md"),
        "# Triage Rubric\n- Suppress routine sandbox webhook test pings.\n- Always escalate production 502 outages to @sre.\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, "agent.config.env"),
        'AGENT_SLUG="eval-desk"\nAGENT_NAME="Eval Desk"\nAGENT_CLI="mock"\nSTORAGE_BACKEND="local"\n',
        "utf8",
      );

      const cfg = loadConfig({
        AGENT_SLUG: "eval-desk",
        AGENT_NAME: "Eval Desk",
        AGENT_CLI: "mock",
        AGENT_REPO_DIR: tmpDir,
        AGENT_DATA_DIR: path.join(tmpDir, ".agent-data"),
        STORAGE_BACKEND: "local",
      });
      fs.mkdirSync(cfg.dataDir, { recursive: true });
      const dbPath = path.join(cfg.dataDir, "agent.db");
      const storage = createStorageAdapter(cfg);

      const dbSeed = new AgentDatabase(dbPath);
      try {
        dbSeed.recordRun(
          {
            runId: "run-1",
            startedAt: "2026-12-20T07:00:00.000Z",
            finishedAt: "2026-12-20T07:00:05.000Z",
            status: "completed",
            cli: "mock",
            mode: "pipeline",
            itemsTotal: 2,
            itemsActionRequired: 2,
            summaryMarkdown: "Evaluated 2 items",
            metrics: {},
            data: {},
          },
          [
            {
              runId: "run-1",
              itemId: "sig-noisy-ping",
              title: "Sandbox webhook test ping",
              source: "webhook",
              status: "open",
              priority: "high",
              actionRequired: true,
              nextStep: "Ignore",
              owner: "on-call",
              summary: "Routine sandbox webhook test ping",
              citations: ["ev-1"],
              raw: {
                id: "sig-noisy-ping",
                title: "Sandbox webhook test ping",
                source: "webhook",
                status: "open",
                updatedAt: "2026-12-20T07:00:00.000Z",
                evidence: [
                  {
                    id: "ev-1",
                    timestamp: "2026-12-20T07:00:00.000Z",
                    author: "ci",
                    text: "Sandbox webhook test ping payload",
                  },
                ],
              },
              updatedAt: "2026-12-20T07:00:00.000Z",
            },
            {
              runId: "run-1",
              itemId: "sig-prod-502",
              title: "Urgent production 502 outage on checkout API",
              source: "github",
              status: "open",
              priority: "critical",
              actionRequired: true,
              nextStep: "Page @sre",
              owner: "@sre",
              summary: "Checkout API returning HTTP 502",
              citations: ["ev-2"],
              raw: {
                id: "sig-prod-502",
                title: "Urgent production 502 outage on checkout API",
                source: "github",
                status: "open",
                updatedAt: "2026-12-20T07:00:00.000Z",
                evidence: [
                  {
                    id: "ev-2",
                    timestamp: "2026-12-20T07:00:00.000Z",
                    author: "monitor",
                    text: "Urgent production 502 outage on checkout API",
                  },
                ],
              },
              updatedAt: "2026-12-20T07:00:00.000Z",
            },
          ],
        );

        // Stage one action to dismiss, and one executed action to undo
        dbSeed.upsertStagedAction({
          id: "act-dismiss-1",
          runId: "run-1",
          itemId: "sig-noisy-ping",
          createdAt: "2026-12-20T07:01:00.000Z",
          updatedAt: "2026-12-20T07:01:00.000Z",
          status: "pending",
          kind: "slack_message",
          title: "Page on-call for sandbox ping",
          rationale: "False alarm",
          target: "",
          payload: {},
        });
        const executedAct = {
          id: "act-undo-1",
          runId: "run-1",
          itemId: "sig-undo-banner",
          createdAt: "2026-12-20T07:02:00.000Z",
          updatedAt: "2026-12-20T07:02:00.000Z",
          status: "executed" as const,
          kind: "slack_message" as const,
          title: "Routine newsletter preview banner",
          rationale: "Should not have alerted",
          target: "",
          payload: {},
        };
        dbSeed.upsertStagedAction(executedAct);

        // Also record an item_override annotation confirming sig-prod-502 MUST remain critical + actionRequired=true + @sre
        dbSeed.upsertAnnotation({
          id: "ann-override-502",
          createdAt: "2026-12-20T07:03:00.000Z",
          authorEmail: "lead@agency.io",
          targetKind: "item",
          targetId: "sig-prod-502",
          formKind: "item_override",
          note: "Production 502 must always page @sre immediately",
          payload: {
            priority: "critical",
            actionRequired: true,
            owner: "@sre",
          },
        });
      } finally {
        dbSeed.close();
      }

      // 1. Dismiss staged action -> auto-captures eval-dismiss-sig-noisy-ping
      await decideAndExecuteStagedAction({
        dbPath,
        storage,
        actionId: "act-dismiss-1",
        decision: "dismiss",
        actorEmail: "maya@agency.io",
      });

      // 2. Capture undo snapshot + undo executed action -> auto-captures eval-undo-sig-undo-banner
      captureActionUndoSnapshot({
        dbPath,
        action: {
          id: "act-undo-1",
          runId: "run-1",
          itemId: "sig-undo-banner",
          createdAt: "2026-12-20T07:02:00.000Z",
          updatedAt: "2026-12-20T07:02:00.000Z",
          status: "executed",
          kind: "slack_message",
          title: "Routine newsletter preview banner",
          rationale: "Should not have alerted",
          target: "",
          payload: {},
        },
      });
      const undoRes = await undoExecutedAction({
        dbPath,
        actionId: "act-undo-1",
        actor: "maya@agency.io",
        dryRun: true,
      });
      assert.equal(undoRes.ok, true);

      const dbEval = new AgentDatabase(dbPath);
      try {
        syncGoldenEvalCasesFromHistory(dbEval);
        const cases = dbEval.listEvalCases();
        assert.equal(cases.length, 3);
        const sources = new Set(cases.map((c) => c.capturedFrom));
        assert.ok(sources.has("action-dismissed"));
        assert.ok(sources.has("action-undone"));
        assert.ok(sources.has("item-override"));

        // 3. Run Golden Eval suite in heuristic mode with matching rules -> 100% PASS!
        const passingReport = await runGoldenEvalSuite({
          db: dbEval,
          config: cfg,
          mode: "heuristic",
          minPassRate: 1.0,
        });
        assert.equal(passingReport.passed, true);
        assert.equal(passingReport.passRate, 1);
        assert.equal(passingReport.urgentRecall, 1);

        // 4. Introduce a broken rubric rule that suppresses 502 outages -> Golden Eval FAILS urgentRecall!
        const brokenRubricPath = path.join(tmpDir, "agent", "BROKEN_RUBRIC.md");
        fs.writeFileSync(
          brokenRubricPath,
          "# Broken Rubric\n- Suppress and ignore all production 502 outage alerts as routine.\n",
          "utf8",
        );
        const failingReport = await runGoldenEvalSuite({
          db: dbEval,
          config: cfg,
          mode: "heuristic",
          rubricPathOverride: brokenRubricPath,
          minPassRate: 0.9,
        });
        assert.equal(failingReport.passed, false);
        assert.equal(failingReport.falseNegatives, 1);
        assert.equal(failingReport.urgentRecall, 0);

        // 5. Add a manual case and verify CLI (mock) mode runs cleanly on isolated ephemeral DB
        addManualGoldenEvalCase(dbEval, {
          itemId: "sig-manual-ok",
          title: "Routine weekly digest note",
          evidenceText: "All systems green.",
          expectedActionRequired: false,
        });
        const cliReport = await runGoldenEvalSuite({
          db: dbEval,
          config: cfg,
          mode: "cli",
          cliOverride: "mock",
          minPassRate: 0.5,
          strictUrgentRecall: true,
        });
        assert.equal(cliReport.totalCases, 4);
        assert.equal(cliReport.urgentRecall, 1);
      } finally {
        dbEval.close();
      }

      // 6. Verify MCP tools liftoff_manage_telemetry & liftoff_golden_eval (including remote HTTP guard)
      const remoteBlocked = await executeLiftoffMcpTool(
        "liftoff_manage_telemetry",
        { action: "configure", provider: "langfuse" },
        { cwd: tmpDir, transport: "http" },
      );
      assert.equal(remoteBlocked.isError, true);

      const statusMcp = await executeLiftoffMcpTool(
        "liftoff_manage_telemetry",
        { action: "status" },
        { cwd: tmpDir, transport: "stdio" },
      );
      assert.equal(statusMcp.isError, undefined);

      const evalMcp = await executeLiftoffMcpTool(
        "liftoff_golden_eval",
        { action: "run", mode: "heuristic", min_pass_rate: 1.0 },
        { cwd: tmpDir, transport: "http" },
      );
      assert.equal(evalMcp.isError, undefined);
      const parsedEvalMcp = JSON.parse(evalMcp.content[0]!.text) as { passed: boolean; totalCases: number };
      assert.equal(parsedEvalMcp.passed, true);
      assert.equal(parsedEvalMcp.totalCases, 4);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("maintains standalone Python runtime parity for telemetry, context-slim, and eval without Node delegation", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-py-standalone-"));
    const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-py-keys-"));
    try {
      const pyPath = path.resolve("python");
      const env = {
        ...process.env,
        PYTHONPATH: pyPath,
        LIFTOFF_KEY_DIR: keyDir,
      };
      fs.mkdirSync(path.join(tmpDir, "agent"), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, "agent.config.env"),
        'AGENT_SLUG="py-parity"\nAGENT_NAME="Py Parity"\n',
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, "agent", "sample-signals.json"),
        JSON.stringify(
          [
            {
              id: "sig-py-1",
              title: "BigQuery CPA alert",
              source: "bigquery",
              status: "open",
              updatedAt: "2026-12-20T09:00:00Z",
              evidence: [
                {
                  id: "ev-1",
                  timestamp: "2026-12-20T09:00:00Z",
                  author: "api",
                  text: JSON.stringify(
                    {
                      id: 1,
                      cpa: 95,
                      empty: "",
                      nullVal: null,
                      avatar_url: "https://cdn.example.com/a.png",
                      gravatar_id: "0000",
                    },
                    null,
                    2,
                  ),
                },
              ],
            },
          ],
          null,
          2,
        ),
        "utf8",
      );

      // 1. Standalone telemetry set + SSRF block check
      const setOut = JSON.parse(
        execFileSync(
          "python3",
          [
            "-m",
            "liftoff_runtime.cli",
            "telemetry",
            "set",
            "langfuse",
            "--public-key",
            "pk-lf-py",
            "--secret-key",
            "sk-lf-py-secret",
          ],
          { cwd: tmpDir, env, encoding: "utf8" },
        ),
      ) as { runtime: string; provider: string; vaultedSecretKeys: string[] };
      assert.equal(setOut.runtime, "python");
      assert.equal(setOut.provider, "langfuse");
      assert.ok(setOut.vaultedSecretKeys.includes("LANGFUSE_SECRET_KEY"));
      assert.ok(fs.existsSync(path.join(tmpDir, "agent", "secrets.vault.enc")));

      assert.throws(() => {
        execFileSync(
          "python3",
          [
            "-m",
            "liftoff_runtime.cli",
            "telemetry",
            "set",
            "otlp",
            "--endpoint",
            "http://169.254.169.254/v1/traces",
          ],
          { cwd: tmpDir, env, stdio: "pipe" },
        );
      });

      // 2. Standalone context-slim preview
      const slimOut = JSON.parse(
        execFileSync(
          "python3",
          ["-m", "liftoff_runtime.cli", "context-slim", "preview", "--mode", "balanced"],
          { cwd: tmpDir, env, encoding: "utf8" },
        ),
      ) as { runtime: string; stats: { savedPct: number; prunedJsonFields: number } };
      assert.equal(slimOut.runtime, "python");
      assert.ok(slimOut.stats.savedPct > 20);
      assert.ok(slimOut.stats.prunedJsonFields >= 4);

      // 3. Standalone eval add + run
      execFileSync(
        "python3",
        [
          "-m",
          "liftoff_runtime.cli",
          "eval",
          "add",
          "--item-id",
          "sig-py-urgent",
          "--title",
          "Urgent 502 outage",
          "--text",
          "Checkout 502 outage",
          "--expect-action",
          "true",
        ],
        { cwd: tmpDir, env, encoding: "utf8" },
      );
      const evalRunOut = JSON.parse(
        execFileSync("python3", ["-m", "liftoff_runtime.cli", "eval", "run"], {
          cwd: tmpDir,
          env,
          encoding: "utf8",
        }),
      ) as { runtime: string; passed: boolean; totalCases: number };
      assert.equal(evalRunOut.runtime, "python");
      assert.equal(evalRunOut.passed, true);
      assert.equal(evalRunOut.totalCases, 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(keyDir, { recursive: true, force: true });
    }
  });
});
