import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { type JsonSchema, validateJsonSchema } from "../cli-runner/schema-validator.ts";
import type { SubscriptionCliExecutor } from "../cli-runner/executor.ts";
import { type AgentConfig, parseEnvFileContent } from "../config.ts";
import {
  assertNotInEmergencyLockdown,
  inspectCommandSafety,
} from "../security/defense-layers.ts";
import { assertSafeExternalUrl, safeExternalFetch } from "../security/network-guard.ts";
import { withResolvedCmsAuthHeaders } from "../security/draft-staging.ts";
import { scrubJsonValue, scrubSecrets } from "../security/redact.ts";
import {
  AgentDatabase,
  type AgentItemRecord,
  type StagedActionKind,
  type StagedActionRecord,
} from "../storage/db.ts";
import { LocalStorageAdapter } from "../storage/local.ts";
import { STORAGE_KEYS, type StorageAdapter } from "../storage/adapter.ts";
import {
  type ComputerUseActionStep,
  getComputerUseApprovalExecutor,
  PlaywrightXvfbSandboxRunner,
} from "./computer-use.ts";
import { captureActionUndoSnapshot } from "./action-undo-verify.ts";
import { captureGoldenEvalCaseFromDbPath } from "./golden-eval.ts";
import { emitBestEffortFeedbackFromDbPath } from "./observability.ts";
import { shouldHoldOutbound } from "./trust-dial.ts";

export const STAGED_ACTIONS_PROPOSAL_SCHEMA: JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["proposed_actions"],
  properties: {
    proposed_actions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["item_id", "kind", "title", "rationale", "target", "payload"],
        properties: {
          item_id: { type: "string", minLength: 1 },
          kind: {
            type: "string",
            enum: ["slack_message", "teams_message", "webhook_post", "http_request"],
          },
          title: { type: "string", minLength: 3 },
          rationale: { type: "string", minLength: 3 },
          target: { type: "string" },
          payload: { type: "object" },
        },
      },
    },
  },
};

export function assertSafeActionTargetUrl(rawUrl: string): URL {
  return assertSafeExternalUrl(rawUrl);
}

/**
 * Stages human-in-the-loop proposed actions into SQLite (`status = "pending"`) when
 * `ACTION_QUEUE_ENABLED=true`. Never executes external writes automatically during scheduled runs.
 */
export async function stageActionsForCompletedRun(opts: {
  config: AgentConfig;
  db: AgentDatabase;
  executor: SubscriptionCliExecutor;
  workDir: string;
  runId: string;
  items: AgentItemRecord[];
}): Promise<StagedActionRecord[]> {
  const { config, db, executor, workDir, runId, items } = opts;
  if (!config.actionQueue.enabled) {
    return [];
  }

  const existingPendingItemIds = new Set(
    db.listStagedActions({ status: "pending", limit: 100 }).map((a) => a.itemId),
  );
  const candidates = items
    .filter((i) => i.actionRequired && !existingPendingItemIds.has(i.itemId))
    .slice(0, config.actionQueue.maxActionsPerRun);

  if (candidates.length === 0) {
    return [];
  }

  const promptLines = [
    "Draft concrete, human-approvable follow-up actions for the urgent items below.",
    "IMPORTANT: These actions will NOT run automatically; a human operator will review, optionally edit, and click 'Approve & Execute'.",
    `Return at most ${config.actionQueue.maxActionsPerRun} proposed_actions matching the JSON schema.`,
    "",
    "Urgent Items:",
    ...candidates.map(
      (i) =>
        `- [${i.priority.toUpperCase()}] ${i.itemId} (${i.title}) - nextStep=${i.nextStep}`,
    ),
  ];

  const rawOut = await executor.executeStructured({
    cli: config.cli,
    model: config.model,
    prompt: promptLines.join("\n"),
    schema: STAGED_ACTIONS_PROPOSAL_SCHEMA,
    workDir,
  });

  const errs = validateJsonSchema(rawOut, STAGED_ACTIONS_PROPOSAL_SCHEMA);
  if (errs.length > 0) {
    return [];
  }

  const parsed = rawOut as {
    proposed_actions: Array<{
      item_id: string;
      kind: StagedActionKind;
      title: string;
      rationale: string;
      target: string;
      payload: Record<string, unknown>;
    }>;
  };

  const nowIso = new Date().toISOString();
  const staged: StagedActionRecord[] = [];
  for (const prop of parsed.proposed_actions.slice(0, config.actionQueue.maxActionsPerRun)) {
    const rec: StagedActionRecord = {
      id: `act-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
      runId,
      itemId: scrubSecrets(prop.item_id),
      createdAt: nowIso,
      updatedAt: nowIso,
      status: "pending",
      kind: prop.kind,
      title: scrubSecrets(prop.title),
      rationale: scrubSecrets(prop.rationale),
      target: scrubSecrets(prop.target ?? ""),
      payload: scrubJsonValue(prop.payload ?? {}),
    };
    db.upsertStagedAction(rec);
    staged.push(rec);
  }

  return staged;
}

function resolveDefaultActionUrl(action: StagedActionRecord): string {
  if (action.target.trim()) return action.target.trim();
  if (action.kind === "slack_message") return (process.env.SLACK_WEBHOOK_URL ?? "").trim();
  if (action.kind === "teams_message") return (process.env.TEAMS_WEBHOOK_URL ?? "").trim();
  return (process.env.OUTBOUND_WEBHOOK_URL ?? "").trim();
}

export function reviewDigest(action: StagedActionRecord) {
  return crypto.createHash("sha256").update(JSON.stringify(action)).digest("hex");
}

export function publishBlocked(action: StagedActionRecord) {
  const receipt = action.payload.impactReceipt;
  return Boolean(action.payload.stagingTwinId) && !(receipt && typeof receipt === "object" &&
    "qaPassed" in receipt && receipt.qaPassed === true);
}

interface ActionDecision {
  expectedDigest?: string;
  dbPath: string;
  repoDir?: string;
  trustMode?: AgentConfig["trustMode"];
  storage: StorageAdapter;
  actionId: string;
  decision: "approve" | "dismiss";
  actorEmail: string;
  overrideTarget?: string;
  overridePayload?: Record<string, unknown>;
}

export async function decideAndExecuteStagedAction(opts: ActionDecision): Promise<StagedActionRecord> {
  if (opts.expectedDigest === undefined) return applyDecision(opts);
  const store = opts.storage.kind === "none" ? new LocalStorageAdapter(path.dirname(opts.dbPath)) : opts.storage;
  const key = "actions/review-locks/" + crypto.createHash("sha256").update(opts.actionId).digest("hex");
  await store.putObject(key, new Date().toISOString(), { ifVersionMatch: "0" });
  try {
    return await applyDecision(opts);
  } finally {
    await store.deleteObject(key);
  }
}

async function applyDecision(opts: ActionDecision): Promise<StagedActionRecord> {
  const db = new AgentDatabase(opts.dbPath);
  let action: StagedActionRecord | undefined;
  try {
    action = db.getStagedAction(opts.actionId);
  } finally {
    db.close();
  }

  if (!action) {
    throw new Error(`Staged action "${opts.actionId}" not found.`);
  }

  if (opts.decision === "approve" && publishBlocked(action)) {
    throw new Error("Resolve the draft checks before publishing.");
  }
  if (opts.expectedDigest !== undefined) {
    if (action.status !== "pending" || reviewDigest(action) !== opts.expectedDigest ||
        opts.overridePayload || opts.overrideTarget) {
      throw new Error("Review the current action and its checks before deciding.");
    }
    if (opts.storage.kind !== "none" &&
        await opts.storage.getObject(`${STORAGE_KEYS.actionDecisionsPrefix}/${action.id}.json`)) {
      throw new Error("This action already has a decision. Refresh the inbox.");
    }
  }

  // Idempotent replay protection: never execute an already-executed action a second time
  if (opts.decision === "approve" && action.status === "executed") {
    return action;
  }
  if (opts.decision === "approve" && await shouldHoldOutbound({
    repoDir: opts.repoDir ?? path.dirname(path.dirname(opts.dbPath)),
    dbPath: opts.dbPath,
    storage: opts.storage,
    trustMode: opts.trustMode,
  })) {
    throw new Error("Shadow Mode holds actions. Switch to Approval Required before approving.");
  }

  const nowIso = new Date().toISOString();
  if (opts.decision === "dismiss") {
    const dismissed: StagedActionRecord = {
      ...action,
      updatedAt: nowIso,
      status: "dismissed",
      decidedBy: opts.actorEmail,
      executionResult: "Dismissed by operator.",
    };
    await persistActionRecord(opts.dbPath, opts.storage, dismissed);
    captureGoldenEvalCaseFromDbPath({
      dbPath: opts.dbPath,
      action: dismissed,
      capturedFrom: "action-dismissed",
      actor: opts.actorEmail,
    });
    await emitBestEffortFeedbackFromDbPath({
      dbPath: opts.dbPath,
      runId: dismissed.runId,
      itemId: dismissed.itemId || dismissed.id,
      actionId: dismissed.id,
      decision: "dismiss",
      actor: opts.actorEmail,
    });
    return dismissed;
  }

  const adjacentConfigPath = path.resolve(path.dirname(opts.dbPath), "..", "agent.config.env");
  const cfgMap = fs.existsSync(adjacentConfigPath)
    ? parseEnvFileContent(fs.readFileSync(adjacentConfigPath, "utf8"))
    : undefined;
  assertNotInEmergencyLockdown(`staged action "${action.id}" (${action.kind})`, cfgMap);

  if (action.kind === "computer_use_action") {
    const effectivePayload = scrubJsonValue(opts.overridePayload ?? action.payload);
    const portalUrl =
      typeof effectivePayload.portalUrl === "string" && effectivePayload.portalUrl.trim()
        ? effectivePayload.portalUrl.trim()
        : action.target.trim();
    const webhookTarget =
      opts.overrideTarget?.trim() || (process.env.OUTBOUND_WEBHOOK_URL ?? "").trim();

    let status: StagedActionRecord["status"] = "executed";
    let executionResult = "";
    let finalTarget = portalUrl;

    try {
      if (webhookTarget) {
        const safeWebhookUrl = assertSafeActionTargetUrl(webhookTarget);
        finalTarget = safeWebhookUrl.toString();
        const resp = await safeExternalFetch(safeWebhookUrl.toString(), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            actionId: action.id,
            kind: action.kind,
            approvedBy: opts.actorEmail,
            portalUrl,
            payload: effectivePayload,
          }),
          signal: AbortSignal.timeout(20_000),
        });
        if (!resp.ok) {
          status = "failed";
          executionResult = `HTTP ${resp.status} from ${safeWebhookUrl.origin}${safeWebhookUrl.pathname}`;
        } else {
          executionResult = `Executed via webhook (POST ${safeWebhookUrl.origin}${safeWebhookUrl.pathname} -> HTTP ${resp.status})`;
        }
      } else {
        const approvalExecutor = getComputerUseApprovalExecutor();
        if (approvalExecutor) {
          if (portalUrl) {
            finalTarget = assertSafeActionTargetUrl(portalUrl).toString();
          }
          const customRes = await approvalExecutor({
            action,
            payload: effectivePayload,
            actorEmail: opts.actorEmail,
          });
          status = customRes?.status ?? "executed";
          executionResult = scrubSecrets(
            customRes?.executionResult ??
              `Executed approved computer-use step on ${finalTarget || "portal"} via registered executor.`,
          );
        } else {
          const isDryRun = Boolean(effectivePayload.dryRun);
          const rawStep =
            effectivePayload.step && typeof effectivePayload.step === "object"
              ? (effectivePayload.step as ComputerUseActionStep)
              : undefined;
          const sandboxRunner = new PlaywrightXvfbSandboxRunner();
          const envStatus = !isDryRun
            ? await sandboxRunner.inspectEnvironment()
            : { xvfbAvailable: false, chromiumAvailable: false, playwrightAvailable: false };

          if (
            !isDryRun &&
            rawStep &&
            portalUrl &&
            envStatus.xvfbAvailable &&
            envStatus.chromiumAvailable &&
            envStatus.playwrightAvailable
          ) {
            const safePortalUrl = assertSafeActionTargetUrl(portalUrl);
            finalTarget = safePortalUrl.toString();
            const obs = await sandboxRunner.executeApprovedStep(safePortalUrl.toString(), rawStep);
            executionResult = `Replayed approved computer-use step (${rawStep.kind}) in Xvfb+Chromium sandbox on ${obs.url}`;
          } else {
            if (portalUrl) {
              finalTarget = assertSafeActionTargetUrl(portalUrl).toString();
            }
            const stepSummary = rawStep?.kind ?? "step";
            executionResult = `Approved computer-use step recorded for portal execution (${stepSummary} on ${finalTarget || "portal"}).`;
          }
        }
      }
    } catch (err) {
      status = "failed";
      executionResult = `Execution error: ${scrubSecrets(err instanceof Error ? err.message : String(err))}`;
    }

    const updated: StagedActionRecord = {
      ...action,
      updatedAt: nowIso,
      status,
      target: finalTarget,
      payload: effectivePayload,
      decidedBy: opts.actorEmail,
      executionResult,
    };
    await persistActionRecord(opts.dbPath, opts.storage, updated);
    if (updated.status === "executed") {
      captureActionUndoSnapshot({
        dbPath: opts.dbPath,
        action: updated,
        ...(typeof updated.payload.verifyAfterMinutes === "number"
          ? { verifyAfterMinutes: updated.payload.verifyAfterMinutes }
          : {}),
      });
      await emitBestEffortFeedbackFromDbPath({
        dbPath: opts.dbPath,
        runId: updated.runId,
        itemId: updated.itemId || updated.id,
        actionId: updated.id,
        decision: "approve",
        actor: opts.actorEmail,
      });
    }
    return updated;
  }

  const effectiveTarget =
    opts.overrideTarget !== undefined ? opts.overrideTarget.trim() : resolveDefaultActionUrl(action);
  const effectivePayload = scrubJsonValue(opts.overridePayload ?? action.payload);

  if (!effectiveTarget) {
    throw new Error(
      `Action "${action.id}" (${action.kind}) requires a target URL (provide target URL or configure SLACK_WEBHOOK_URL / TEAMS_WEBHOOK_URL / OUTBOUND_WEBHOOK_URL).`,
    );
  }

  if (effectivePayload.mcpLogicalTarget === true && !/^https?:\/\//i.test(effectiveTarget)) {
    const logicalUpdated: StagedActionRecord = {
      ...action,
      updatedAt: nowIso,
      status: "executed",
      target: effectiveTarget,
      payload: effectivePayload,
      decidedBy: opts.actorEmail,
      executionResult: `Approved staged draft (${effectiveTarget}); marked ready for production promotion.`,
    };
    await persistActionRecord(opts.dbPath, opts.storage, logicalUpdated);
    captureActionUndoSnapshot({
      dbPath: opts.dbPath,
      action: logicalUpdated,
      ...(typeof logicalUpdated.payload.verifyAfterMinutes === "number"
        ? { verifyAfterMinutes: logicalUpdated.payload.verifyAfterMinutes }
        : {}),
    });
    await emitBestEffortFeedbackFromDbPath({
      dbPath: opts.dbPath,
      runId: logicalUpdated.runId,
      itemId: logicalUpdated.itemId || logicalUpdated.id,
      actionId: logicalUpdated.id,
      decision: "approve",
      actor: opts.actorEmail,
    });
    return logicalUpdated;
  }

  const safeUrl = assertSafeActionTargetUrl(effectiveTarget);
  let status: StagedActionRecord["status"] = "executed";
  let executionResult = "";
  const repoDirForAuth = opts.repoDir
    ? path.resolve(opts.repoDir)
    : path.resolve(path.dirname(opts.dbPath), "..");
  const authEnvVar =
    typeof effectivePayload.authEnvVar === "string" && effectivePayload.authEnvVar.trim()
      ? effectivePayload.authEnvVar.trim()
      : undefined;

  try {
    let bodyObj: unknown = effectivePayload;
    let method = "POST";
    const idempotencyKey =
      typeof effectivePayload.idempotencyKey === "string" && effectivePayload.idempotencyKey.trim()
        ? effectivePayload.idempotencyKey.trim()
        : `liftoff-idem-${crypto
            .createHash("sha256")
            .update(`${action.id}:${action.kind}:${safeUrl.toString()}`)
            .digest("hex")
            .slice(0, 32)}`;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    };

    if (action.kind === "slack_message") {
      const text =
        typeof effectivePayload.text === "string"
          ? effectivePayload.text
          : `*${action.title}*\n${action.rationale}`;
      bodyObj = { text: scrubSecrets(text) };
    } else if (action.kind === "teams_message") {
      const text =
        typeof effectivePayload.text === "string"
          ? effectivePayload.text
          : `${action.title} - ${action.rationale}`;
      bodyObj = {
        "@type": "MessageCard",
        "@context": "http://schema.org/extensions",
        title: scrubSecrets(action.title),
        text: scrubSecrets(text),
      };
    } else if (action.kind === "http_request") {
      if (typeof effectivePayload.method === "string") {
        method = effectivePayload.method.toUpperCase();
      }
      if (effectivePayload.body !== undefined) {
        bodyObj = effectivePayload.body;
      }
    }

    if (typeof effectivePayload.command === "string") {
      const cmdVerdict = inspectCommandSafety(effectivePayload.command);
      if (!cmdVerdict.allowed) {
        throw new Error(`Command safety firewall blocked payload: ${cmdVerdict.reason}`);
      }
    }

    const resp = await withResolvedCmsAuthHeaders(repoDirForAuth, authEnvVar, async (authHeaders) =>
      safeExternalFetch(safeUrl.toString(), {
        method,
        headers: { ...headers, ...authHeaders },
        body: method === "GET" || method === "HEAD" ? undefined : JSON.stringify(bodyObj),
        signal: AbortSignal.timeout(20_000),
      }),
    );

    if (!resp.ok) {
      status = "failed";
      executionResult = `HTTP ${resp.status} from ${safeUrl.origin}${safeUrl.pathname}`;
    } else {
      executionResult = `Executed (${method} ${safeUrl.origin}${safeUrl.pathname} -> HTTP ${resp.status})`;
    }
  } catch (err) {
    status = "failed";
    executionResult = `Execution error: ${scrubSecrets(err instanceof Error ? err.message : String(err))}`;
  }

  const updated: StagedActionRecord = {
    ...action,
    updatedAt: nowIso,
    status,
    target: safeUrl.toString(),
    payload: effectivePayload,
    decidedBy: opts.actorEmail,
    executionResult,
  };
  await persistActionRecord(opts.dbPath, opts.storage, updated);
  if (updated.status === "executed") {
    captureActionUndoSnapshot({
      dbPath: opts.dbPath,
      action: updated,
      ...(typeof updated.payload.verifyAfterMinutes === "number"
        ? { verifyAfterMinutes: updated.payload.verifyAfterMinutes }
        : {}),
    });
    await emitBestEffortFeedbackFromDbPath({
      dbPath: opts.dbPath,
      runId: updated.runId,
      itemId: updated.itemId || updated.id,
      actionId: updated.id,
      decision: "approve",
      actor: opts.actorEmail,
    });
  }
  return updated;
}

async function persistActionRecord(
  dbPath: string,
  storage: StorageAdapter,
  record: StagedActionRecord,
): Promise<void> {
  const db = new AgentDatabase(dbPath);
  try {
    db.upsertStagedAction(record);
    db.appendSecurityAuditEvent({
      eventType: `staged_action_${record.status}`,
      actor: record.decidedBy ?? "operator",
      summary: `Staged action ${record.id} (${record.kind}) marked ${record.status}`,
      metadata: { actionId: record.id, kind: record.kind, status: record.status },
    });
  } finally {
    db.close();
  }

  if (storage.kind !== "none") {
    await storage.putObject(
      `${STORAGE_KEYS.actionDecisionsPrefix}/${record.id}.json`,
      JSON.stringify(record, null, 2),
      { contentType: "application/json" },
    );
  }
}
