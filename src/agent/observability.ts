import fs from "node:fs";
import path from "node:path";
import { type AgentConfig, loadConfig } from "../config.ts";
import { safeExternalFetch } from "../security/network-guard.ts";
import { scanForLeakedSecrets, scrubJsonValue, scrubSecrets } from "../security/redact.ts";
import { type AgentDatabase, sha256Hex } from "../storage/db.ts";

export type ActiveTelemetryBackendKind = "otlp" | "langfuse" | "phoenix" | "posthog";

export interface ResolvedTelemetryTarget {
  kind: ActiveTelemetryBackendKind;
  label: string;
  tracesEndpoint: string;
  scoresEndpoint?: string;
  headers: Record<string, string>;
  allowLocal: boolean;
}

export interface PipelineStageSpanInput {
  name: string;
  kind?: "INTERNAL" | "CLIENT";
  startedAtMs: number;
  finishedAtMs: number;
  status?: "ok" | "error";
  attributes?: Record<string, string | number | boolean>;
}

export interface RunTelemetryPayload {
  agentSlug: string;
  agentName: string;
  runId: string;
  startedAt: string;
  finishedAt: string;
  status: "completed" | "held" | "failed" | "paused";
  cli: string;
  model?: string;
  mode: string;
  itemsTotal: number;
  itemsActionRequired: number;
  cacheHits: number;
  evaluatedCount: number;
  retriedCount: number;
  contextSlimOriginalChars?: number;
  contextSlimSavedChars?: number;
  contextSlimSavedPct?: number;
  scopedRulesUsed?: number;
  scopedRulesTotal?: number;
  judgeModel?: string;
  judgePassCount?: number;
  judgeFailCount?: number;
  stageSpans?: PipelineStageSpanInput[];
}

export type HumanFeedbackDecision = "approve" | "dismiss" | "undo" | "override";

export interface HumanFeedbackScoreInput {
  agentSlug: string;
  runId: string;
  itemId: string;
  actionId?: string;
  decision: HumanFeedbackDecision;
  actor: string;
  score?: number;
  comment?: string;
  timestampIso?: string;
}

export interface TelemetryExportResult {
  traceId: string;
  rootSpanId: string;
  exportedTargets: string[];
  skippedReason?: string;
  errors: Array<{ target: string; error: string }>;
}

const TELEMETRY_LEDGER_STATE_KEY = "telemetry:recent_exports_v1";

export function deriveRunTraceId(agentSlug: string, runId: string): string {
  const hex = sha256Hex(`liftoff-trace:v1:${agentSlug.trim() || "agent"}:${runId.trim() || "run"}`).slice(
    0,
    32,
  );
  return /^0+$/.test(hex) ? `1${hex.slice(1)}` : hex;
}

export function deriveSpanId(seed: string): string {
  const hex = sha256Hex(`liftoff-span:v1:${seed}`).slice(0, 16);
  return /^0+$/.test(hex) ? `1${hex.slice(1)}` : hex;
}

export function parseOtlpHeaders(raw?: string): Record<string, string> {
  if (!raw?.trim()) return {};
  const headers: Record<string, string> = {};
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const valRaw = trimmed.slice(eq + 1).trim();
    if (!key || !valRaw) continue;
    try {
      headers[key] = decodeURIComponent(valRaw);
    } catch {
      headers[key] = valRaw;
    }
  }
  return headers;
}

function normalizeOtlpTracesUrl(rawEndpoint: string): string {
  const trimmed = rawEndpoint.trim().replace(/\/+$/, "");
  if (trimmed.endsWith("/v1/traces")) {
    return trimmed;
  }
  return `${trimmed}/v1/traces`;
}

export function resolveActiveTelemetryTargets(config: AgentConfig): ResolvedTelemetryTarget[] {
  const obs = config.observability;
  if (obs.provider === "off") {
    return [];
  }

  const targets: ResolvedTelemetryTarget[] = [];
  const wantAuto = obs.provider === "auto";

  if (
    (obs.provider === "langfuse" || wantAuto) &&
    obs.langfusePublicKey &&
    obs.langfuseSecretKey
  ) {
    const basic = Buffer.from(`${obs.langfusePublicKey}:${obs.langfuseSecretKey}`, "utf8").toString(
      "base64",
    );
    targets.push({
      kind: "langfuse",
      label: `Langfuse (${obs.langfuseBaseUrl})`,
      tracesEndpoint: `${obs.langfuseBaseUrl}/api/public/otel/v1/traces`,
      scoresEndpoint: `${obs.langfuseBaseUrl}/api/public/scores`,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Basic ${basic}`,
      },
      allowLocal: obs.allowLocalCollector,
    });
  }

  if ((obs.provider === "phoenix" || wantAuto) && obs.phoenixEndpoint) {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (obs.phoenixApiKey) {
      headers.Authorization = `Bearer ${obs.phoenixApiKey}`;
      headers.api_key = obs.phoenixApiKey;
    }
    targets.push({
      kind: "phoenix",
      label: `Arize Phoenix (${obs.phoenixEndpoint})`,
      tracesEndpoint: normalizeOtlpTracesUrl(obs.phoenixEndpoint),
      headers,
      allowLocal: true,
    });
  }

  if ((obs.provider === "otlp" || wantAuto) && obs.otlpEndpoint) {
    targets.push({
      kind: "otlp",
      label: `OpenTelemetry OTLP (${obs.otlpEndpoint})`,
      tracesEndpoint: normalizeOtlpTracesUrl(obs.otlpEndpoint),
      headers: {
        "Content-Type": "application/json",
        ...parseOtlpHeaders(obs.otlpHeadersRaw),
      },
      allowLocal: obs.allowLocalCollector,
    });
  }

  if (
    (obs.provider === "posthog" || (wantAuto && obs.posthogLlmAnalytics)) &&
    obs.posthogApiKey
  ) {
    targets.push({
      kind: "posthog",
      label: `PostHog LLM Analytics (${obs.posthogHost})`,
      tracesEndpoint: `${obs.posthogHost}/capture/`,
      scoresEndpoint: `${obs.posthogHost}/capture/`,
      headers: {
        "Content-Type": "application/json",
      },
      allowLocal: obs.allowLocalCollector,
    });
  }

  return targets;
}

interface OtlpKeyValue {
  key: string;
  value:
    | { stringValue: string }
    | { intValue: string }
    | { doubleValue: number }
    | { boolValue: boolean };
}

function toOtlpAttributes(attrs: Record<string, string | number | boolean | undefined>): OtlpKeyValue[] {
  const out: OtlpKeyValue[] = [];
  for (const [rawKey, rawVal] of Object.entries(attrs)) {
    if (rawVal === undefined) continue;
    const key = scrubSecrets(rawKey);
    if (typeof rawVal === "boolean") {
      out.push({ key, value: { boolValue: rawVal } });
    } else if (typeof rawVal === "number" && Number.isFinite(rawVal)) {
      if (Number.isInteger(rawVal)) {
        out.push({ key, value: { intValue: String(rawVal) } });
      } else {
        out.push({ key, value: { doubleValue: rawVal } });
      }
    } else {
      const cleanStr = scrubSecrets(String(rawVal));
      if (scanForLeakedSecrets(cleanStr, `otel:${key}`).length === 0) {
        out.push({ key, value: { stringValue: cleanStr } });
      } else {
        out.push({ key, value: { stringValue: "[REDACTED]" } });
      }
    }
  }
  return out;
}

function msToUnixNanoString(ms: number): string {
  const safeMs = Number.isFinite(ms) && ms > 0 ? Math.round(ms) : Date.now();
  return (BigInt(safeMs) * 1_000_000n).toString();
}

export function buildOtlpRunTraceRequest(
  config: AgentConfig,
  payload: RunTelemetryPayload,
): {
  traceId: string;
  rootSpanId: string;
  body: Record<string, unknown>;
} {
  const traceId = deriveRunTraceId(payload.agentSlug, payload.runId);
  const rootSpanId = deriveSpanId(`${payload.agentSlug}:${payload.runId}:root`);
  const startMs = Date.parse(payload.startedAt) || Date.now();
  const endMs = Math.max(startMs + 1, Date.parse(payload.finishedAt) || Date.now());

  const rootAttrs = toOtlpAttributes({
    "gen_ai.system": payload.cli,
    "gen_ai.operation.name": `liftoff.${payload.mode}`,
    "gen_ai.request.model": payload.model || `${payload.cli}-subscription`,
    "openinference.span.kind": "AGENT",
    "liftoff.agent.slug": payload.agentSlug,
    "liftoff.agent.name": payload.agentName,
    "liftoff.run.id": payload.runId,
    "liftoff.run.status": payload.status,
    "liftoff.items.total": payload.itemsTotal,
    "liftoff.items.action_required": payload.itemsActionRequired,
    "liftoff.cache.hits": payload.cacheHits,
    "liftoff.evaluated.count": payload.evaluatedCount,
    "liftoff.retried.count": payload.retriedCount,
    "liftoff.context_slim.original_chars": payload.contextSlimOriginalChars,
    "liftoff.context_slim.saved_chars": payload.contextSlimSavedChars,
    "liftoff.context_slim.saved_pct": payload.contextSlimSavedPct,
    "liftoff.memory.scoped_rules_used": payload.scopedRulesUsed,
    "liftoff.memory.scoped_rules_total": payload.scopedRulesTotal,
    "liftoff.judge.model": payload.judgeModel,
    "liftoff.judge.pass_count": payload.judgePassCount,
    "liftoff.judge.fail_count": payload.judgeFailCount,
  });

  const spans: Array<Record<string, unknown>> = [
    {
      traceId,
      spanId: rootSpanId,
      name: scrubSecrets(`liftoff.run.${payload.mode}`),
      kind: 1,
      startTimeUnixNano: msToUnixNanoString(startMs),
      endTimeUnixNano: msToUnixNanoString(endMs),
      attributes: rootAttrs,
      status: {
        code: payload.status === "failed" || payload.status === "held" ? 2 : 1,
        message: payload.status,
      },
    },
  ];

  for (const [idx, stage] of (payload.stageSpans ?? []).entries()) {
    const childSpanId = deriveSpanId(`${payload.agentSlug}:${payload.runId}:stage:${idx}:${stage.name}`);
    spans.push({
      traceId,
      spanId: childSpanId,
      parentSpanId: rootSpanId,
      name: scrubSecrets(stage.name),
      kind: stage.kind === "CLIENT" ? 3 : 1,
      startTimeUnixNano: msToUnixNanoString(stage.startedAtMs),
      endTimeUnixNano: msToUnixNanoString(Math.max(stage.startedAtMs + 1, stage.finishedAtMs)),
      attributes: toOtlpAttributes(stage.attributes ?? {}),
      status: {
        code: stage.status === "error" ? 2 : 1,
      },
    });
  }

  return {
    traceId,
    rootSpanId,
    body: {
      resourceSpans: [
        {
          resource: {
            attributes: toOtlpAttributes({
              "service.name": config.observability.serviceName || `liftoff-${payload.agentSlug}`,
              "service.namespace": "liftoff",
              "deployment.environment": config.storage.backend,
            }),
          },
          scopeSpans: [
            {
              scope: {
                name: "@tntgrowth/liftoff",
                version: "1.0.0",
              },
              spans,
            },
          ],
        },
      ],
    },
  };
}

function recordLocalTelemetryLedger(
  db: AgentDatabase | undefined,
  entry: Record<string, unknown>,
): void {
  if (!db) return;
  try {
    const existing = db.getState<Array<Record<string, unknown>>>(TELEMETRY_LEDGER_STATE_KEY) ?? [];
    const next = [scrubJsonValue(entry), ...existing].slice(0, 50);
    db.setState(TELEMETRY_LEDGER_STATE_KEY, next);
  } catch {
    // Non-fatal if DB is read-only or closed
  }
}

export function listRecentTelemetryExports(db: AgentDatabase): Array<Record<string, unknown>> {
  return db.getState<Array<Record<string, unknown>>>(TELEMETRY_LEDGER_STATE_KEY) ?? [];
}

export async function exportRunTelemetrySpans(opts: {
  config: AgentConfig;
  payload: RunTelemetryPayload;
  db?: AgentDatabase;
  fetchImpl?: typeof fetch;
}): Promise<TelemetryExportResult> {
  const { config, payload, db, fetchImpl } = opts;
  const targets = resolveActiveTelemetryTargets(config);
  const { traceId, rootSpanId, body: otlpBody } = buildOtlpRunTraceRequest(config, payload);

  if (targets.length === 0) {
    recordLocalTelemetryLedger(db, {
      kind: "run_trace",
      traceId,
      runId: payload.runId,
      status: payload.status,
      exportedTargets: [],
      cacheHits: payload.cacheHits,
      evaluatedCount: payload.evaluatedCount,
      contextSlimSavedPct: payload.contextSlimSavedPct ?? 0,
      recordedAt: new Date().toISOString(),
    });
    return {
      traceId,
      rootSpanId,
      exportedTargets: [],
      skippedReason: "No external telemetry target configured (local trace ledger updated).",
      errors: [],
    };
  }

  const exportedTargets: string[] = [];
  const errors: Array<{ target: string; error: string }> = [];
  const durationSec = Math.max(
    0.001,
    ((Date.parse(payload.finishedAt) || Date.now()) -
      (Date.parse(payload.startedAt) || Date.now())) /
      1000,
  );

  for (const target of targets) {
    try {
      if (target.kind === "posthog") {
        const posthogPayload = {
          api_key: config.observability.posthogApiKey,
          event: "$ai_generation",
          distinct_id: `liftoff:${payload.agentSlug}`,
          timestamp: payload.finishedAt,
          properties: scrubJsonValue({
            $ai_trace_id: traceId,
            $ai_span_id: rootSpanId,
            $ai_span_name: `liftoff.run.${payload.mode}`,
            $ai_provider: payload.cli,
            $ai_model: payload.model || `${payload.cli}-subscription`,
            $ai_latency: Number(durationSec.toFixed(3)),
            $ai_is_error: payload.status === "failed" || payload.status === "held",
            liftoff_agent_slug: payload.agentSlug,
            liftoff_run_id: payload.runId,
            liftoff_run_status: payload.status,
            liftoff_items_total: payload.itemsTotal,
            liftoff_items_action_required: payload.itemsActionRequired,
            liftoff_cache_hits: payload.cacheHits,
            liftoff_evaluated_count: payload.evaluatedCount,
            liftoff_context_slim_saved_pct: payload.contextSlimSavedPct ?? 0,
            liftoff_scoped_rules_used: payload.scopedRulesUsed ?? 0,
          }),
        };
        const resp = await safeExternalFetch(
          target.tracesEndpoint,
          {
            method: "POST",
            headers: target.headers,
            body: JSON.stringify(posthogPayload),
            signal: AbortSignal.timeout(8_000),
          },
          {
            fetchImpl,
            allowPrivateNetworks: target.allowLocal,
          },
        );
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
      } else {
        const resp = await safeExternalFetch(
          target.tracesEndpoint,
          {
            method: "POST",
            headers: target.headers,
            body: JSON.stringify(otlpBody),
            signal: AbortSignal.timeout(8_000),
          },
          {
            fetchImpl,
            allowPrivateNetworks: target.allowLocal,
          },
        );
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
      }
      exportedTargets.push(target.kind);
    } catch (err) {
      errors.push({
        target: target.kind,
        error: scrubSecrets(err instanceof Error ? err.message : String(err)),
      });
    }
  }

  recordLocalTelemetryLedger(db, {
    kind: "run_trace",
    traceId,
    runId: payload.runId,
    status: payload.status,
    exportedTargets,
    errors,
    cacheHits: payload.cacheHits,
    evaluatedCount: payload.evaluatedCount,
    contextSlimSavedPct: payload.contextSlimSavedPct ?? 0,
    recordedAt: new Date().toISOString(),
  });

  return {
    traceId,
    rootSpanId,
    exportedTargets,
    errors,
  };
}

export async function exportActionFeedbackScore(opts: {
  config: AgentConfig;
  input: HumanFeedbackScoreInput;
  db?: AgentDatabase;
  fetchImpl?: typeof fetch;
}): Promise<TelemetryExportResult> {
  const { config, input, db, fetchImpl } = opts;
  const targets = resolveActiveTelemetryTargets(config);
  const traceId = deriveRunTraceId(input.agentSlug, input.runId || "latest");
  const rootSpanId = deriveSpanId(`${input.agentSlug}:${input.runId || "latest"}:root`);
  const feedbackSpanId = deriveSpanId(
    `${input.agentSlug}:${input.runId}:${input.itemId}:${input.actionId ?? ""}:${input.decision}:${Date.now()}`,
  );
  const numericScore =
    input.score !== undefined
      ? input.score
      : input.decision === "approve"
        ? 1
        : 0;
  const nowIso = input.timestampIso ?? new Date().toISOString();
  const nowMs = Date.parse(nowIso) || Date.now();
  const cleanComment = scrubSecrets(
    input.comment ??
      `Operator ${input.actor} recorded ${input.decision} on item ${input.itemId}${input.actionId ? ` (${input.actionId})` : ""}.`,
  );

  if (targets.length === 0) {
    recordLocalTelemetryLedger(db, {
      kind: "human_feedback",
      traceId,
      runId: input.runId,
      itemId: input.itemId,
      actionId: input.actionId,
      decision: input.decision,
      score: numericScore,
      exportedTargets: [],
      recordedAt: nowIso,
    });
    return {
      traceId,
      rootSpanId: feedbackSpanId,
      exportedTargets: [],
      skippedReason: "No external telemetry target configured (local feedback ledger updated).",
      errors: [],
    };
  }

  const exportedTargets: string[] = [];
  const errors: Array<{ target: string; error: string }> = [];

  for (const target of targets) {
    try {
      if (target.kind === "langfuse" && target.scoresEndpoint) {
        const scoreBody = {
          id: `score-${feedbackSpanId}`,
          traceId,
          name: "operator_action_feedback",
          value: numericScore,
          dataType: "NUMERIC",
          comment: cleanComment,
        };
        const resp = await safeExternalFetch(
          target.scoresEndpoint,
          {
            method: "POST",
            headers: target.headers,
            body: JSON.stringify(scoreBody),
            signal: AbortSignal.timeout(8_000),
          },
          { fetchImpl, allowPrivateNetworks: target.allowLocal },
        );
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
      } else if (target.kind === "posthog" && target.scoresEndpoint) {
        const phBody = {
          api_key: config.observability.posthogApiKey,
          event: "$ai_metric",
          distinct_id: `liftoff:${input.agentSlug}`,
          timestamp: nowIso,
          properties: scrubJsonValue({
            $ai_trace_id: traceId,
            $ai_span_id: rootSpanId,
            $ai_metric_name: "operator_action_feedback",
            $ai_metric_value: numericScore,
            liftoff_feedback_decision: input.decision,
            liftoff_item_id: input.itemId,
            liftoff_action_id: input.actionId ?? "",
            liftoff_actor: scrubSecrets(input.actor),
            liftoff_comment: cleanComment,
          }),
        };
        const resp = await safeExternalFetch(
          target.scoresEndpoint,
          {
            method: "POST",
            headers: target.headers,
            body: JSON.stringify(phBody),
            signal: AbortSignal.timeout(8_000),
          },
          { fetchImpl, allowPrivateNetworks: target.allowLocal },
        );
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
      } else {
        const feedbackOtlp = {
          resourceSpans: [
            {
              resource: {
                attributes: toOtlpAttributes({
                  "service.name":
                    config.observability.serviceName || `liftoff-${input.agentSlug}`,
                  "service.namespace": "liftoff",
                }),
              },
              scopeSpans: [
                {
                  scope: { name: "@tntgrowth/liftoff", version: "1.0.0" },
                  spans: [
                    {
                      traceId,
                      spanId: feedbackSpanId,
                      parentSpanId: rootSpanId,
                      name: "liftoff.human_feedback",
                      kind: 1,
                      startTimeUnixNano: msToUnixNanoString(nowMs),
                      endTimeUnixNano: msToUnixNanoString(nowMs + 1),
                      attributes: toOtlpAttributes({
                        "openinference.span.kind": "EVALUATOR",
                        "eval.name": "operator_action_feedback",
                        "eval.score": numericScore,
                        "eval.label": input.decision,
                        "eval.explanation": cleanComment,
                        "liftoff.item.id": input.itemId,
                        "liftoff.action.id": input.actionId,
                        "liftoff.actor": input.actor,
                      }),
                      status: { code: 1 },
                    },
                  ],
                },
              ],
            },
          ],
        };
        const resp = await safeExternalFetch(
          target.tracesEndpoint,
          {
            method: "POST",
            headers: target.headers,
            body: JSON.stringify(feedbackOtlp),
            signal: AbortSignal.timeout(8_000),
          },
          { fetchImpl, allowPrivateNetworks: target.allowLocal },
        );
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
      }
      exportedTargets.push(target.kind);
    } catch (err) {
      errors.push({
        target: target.kind,
        error: scrubSecrets(err instanceof Error ? err.message : String(err)),
      });
    }
  }

  recordLocalTelemetryLedger(db, {
    kind: "human_feedback",
    traceId,
    runId: input.runId,
    itemId: input.itemId,
    actionId: input.actionId,
    decision: input.decision,
    score: numericScore,
    exportedTargets,
    errors,
    recordedAt: nowIso,
  });

  return {
    traceId,
    rootSpanId: feedbackSpanId,
    exportedTargets,
    errors,
  };
}

/**
 * Best-effort helper to load adjacent `agent.config.env` from a SQLite `dbPath` and emit
 * a non-blocking human feedback score when operators approve, dismiss, or undo actions.
 */
export async function emitBestEffortFeedbackFromDbPath(opts: {
  dbPath: string;
  runId: string;
  itemId: string;
  actionId?: string;
  decision: HumanFeedbackDecision;
  actor: string;
  comment?: string;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  try {
    const repoCandidate = path.resolve(path.dirname(opts.dbPath), "..");
    const hasConfig =
      fs.existsSync(path.join(repoCandidate, "agent.config.env")) ||
      fs.existsSync(path.join(repoCandidate, "agent.config.env.example"));
    const cfg = loadConfig({
      ...process.env,
      ...(hasConfig ? { AGENT_REPO_DIR: repoCandidate } : {}),
      AGENT_DATA_DIR: path.dirname(path.resolve(opts.dbPath)),
    });
    await exportActionFeedbackScore({
      config: cfg,
      input: {
        agentSlug: cfg.slug,
        runId: opts.runId,
        itemId: opts.itemId,
        actionId: opts.actionId,
        decision: opts.decision,
        actor: opts.actor,
        comment: opts.comment,
      },
      fetchImpl: opts.fetchImpl,
    });
  } catch {
    // Non-fatal best-effort feedback emission
  }
}
