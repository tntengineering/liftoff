import fs from "node:fs";
import path from "node:path";
import { parseEnvFileContent } from "../config.ts";
import { assertNotInEmergencyLockdown } from "../security/defense-layers.ts";
import { withResolvedCmsAuthHeaders } from "../security/draft-staging.ts";
import { assertSafeExternalUrl, safeExternalFetch } from "../security/network-guard.ts";
import { scanForLeakedSecrets, scrubJsonValue, scrubSecrets } from "../security/redact.ts";
import {
  AgentDatabase,
  type AgentItemRecord,
  type StagedActionRecord,
} from "../storage/db.ts";
import { captureGoldenEvalCaseFromAction } from "./golden-eval.ts";
import { emitBestEffortFeedbackFromDbPath } from "./observability.ts";

export interface ActionUndoRecord {
  actionId: string;
  itemId: string;
  kind: StagedActionRecord["kind"];
  title: string;
  executedAt: string;
  reversible: boolean;
  undoTarget: string;
  undoMethod: "POST" | "PUT" | "PATCH";
  authEnvVar?: string;
  beforeSnapshot: Record<string, unknown>;
  undoPayload: Record<string, unknown>;
  undoStatus: "available" | "undone" | "not_reversible" | "failed";
  undoneAt?: string;
  undoneBy?: string;
  undoResult?: string;
  verifyAfterMinutes: number;
  verifyDueAt: string;
  verificationStatus: "pending" | "verified" | "degraded" | "skipped";
  verifiedAt?: string;
  verificationSummary?: string;
}

const ACTION_UNDO_LEDGER_KEY = "action_undo_ledger_v1";
const MAX_UNDO_LEDGER_RECORDS = 200;
const DEFAULT_VERIFY_AFTER_MINUTES = 240;

const DEGRADED_ITEM_STATUSES = new Set([
  "stalled",
  "failed",
  "error",
  "erroring",
  "degraded",
  "down",
  "outage",
  "halted",
]);

const RESOLVED_ITEM_STATUSES = new Set([
  "resolved",
  "closed",
  "done",
  "fixed",
  "healthy",
  "ok",
  "completed",
  "recovered",
  "mitigated",
]);

function asPlainRecord(value: unknown): Record<string, unknown> | undefined {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return undefined;
}

function normalizeUndoMethod(raw: unknown): "POST" | "PUT" | "PATCH" {
  if (typeof raw === "string") {
    const upper = raw.trim().toUpperCase();
    if (upper === "PUT" || upper === "PATCH" || upper === "POST") {
      return upper;
    }
  }
  return "POST";
}

function normalizeActionKind(raw: unknown): StagedActionRecord["kind"] {
  if (
    raw === "slack_message" ||
    raw === "teams_message" ||
    raw === "webhook_post" ||
    raw === "http_request" ||
    raw === "computer_use_action"
  ) {
    return raw;
  }
  return "webhook_post";
}

function readUndoLedgerFromDb(db: AgentDatabase): ActionUndoRecord[] {
  const raw = db.getState<unknown>(ACTION_UNDO_LEDGER_KEY);
  const rawList: unknown[] = Array.isArray(raw)
    ? raw
    : raw !== null && typeof raw === "object" && Array.isArray((raw as { records?: unknown[] }).records)
      ? ((raw as { records: unknown[] }).records ?? [])
      : [];

  const out: ActionUndoRecord[] = [];
  for (const item of rawList) {
    const obj = asPlainRecord(item);
    if (!obj) continue;
    const actionId = typeof obj.actionId === "string" ? obj.actionId : "";
    if (!actionId) continue;

    const undoStatus: ActionUndoRecord["undoStatus"] =
      obj.undoStatus === "undone" ||
      obj.undoStatus === "not_reversible" ||
      obj.undoStatus === "failed"
        ? obj.undoStatus
        : "available";

    const verificationStatus: ActionUndoRecord["verificationStatus"] =
      obj.verificationStatus === "verified" ||
      obj.verificationStatus === "degraded" ||
      obj.verificationStatus === "skipped"
        ? obj.verificationStatus
        : "pending";

    out.push({
      actionId,
      itemId: typeof obj.itemId === "string" ? obj.itemId : "",
      kind: normalizeActionKind(obj.kind),
      title: typeof obj.title === "string" ? obj.title : "",
      executedAt: typeof obj.executedAt === "string" ? obj.executedAt : "",
      reversible: typeof obj.reversible === "boolean" ? obj.reversible : undoStatus !== "not_reversible",
      undoTarget: typeof obj.undoTarget === "string" ? obj.undoTarget : "",
      undoMethod: normalizeUndoMethod(obj.undoMethod),
      authEnvVar: typeof obj.authEnvVar === "string" && obj.authEnvVar.trim() ? obj.authEnvVar.trim() : undefined,
      beforeSnapshot: asPlainRecord(obj.beforeSnapshot) ?? {},
      undoPayload: asPlainRecord(obj.undoPayload) ?? {},
      undoStatus,
      undoneAt: typeof obj.undoneAt === "string" && obj.undoneAt ? obj.undoneAt : undefined,
      undoneBy: typeof obj.undoneBy === "string" && obj.undoneBy ? obj.undoneBy : undefined,
      undoResult: typeof obj.undoResult === "string" && obj.undoResult ? obj.undoResult : undefined,
      verifyAfterMinutes:
        typeof obj.verifyAfterMinutes === "number" && Number.isFinite(obj.verifyAfterMinutes)
          ? obj.verifyAfterMinutes
          : DEFAULT_VERIFY_AFTER_MINUTES,
      verifyDueAt: typeof obj.verifyDueAt === "string" ? obj.verifyDueAt : "",
      verificationStatus,
      verifiedAt: typeof obj.verifiedAt === "string" && obj.verifiedAt ? obj.verifiedAt : undefined,
      verificationSummary:
        typeof obj.verificationSummary === "string" && obj.verificationSummary
          ? obj.verificationSummary
          : undefined,
    });
  }

  return out;
}

function writeUndoLedgerToDb(db: AgentDatabase, records: ActionUndoRecord[]): void {
  const bounded = records.slice(0, MAX_UNDO_LEDGER_RECORDS);
  const scrubbed = scrubJsonValue(bounded);
  const serialized = JSON.stringify(scrubbed);
  const findings = scanForLeakedSecrets(serialized, ACTION_UNDO_LEDGER_KEY);
  if (findings.length > 0) {
    throw new Error(
      `Blocked undo ledger persistence due to leaked secret finding (${findings[0]?.kind ?? "secret"}).`,
    );
  }
  db.setState(ACTION_UNDO_LEDGER_KEY, scrubbed);
}

function buildSynthesizedRecord(opts: {
  action: StagedActionRecord;
  beforeSnapshot?: Record<string, unknown>;
  undoTarget?: string;
  undoPayload?: Record<string, unknown>;
  verifyAfterMinutes?: number;
  nowMs?: number;
}): ActionUndoRecord {
  const { action } = opts;
  const payloadObj = asPlainRecord(action.payload) ?? {};

  const rawBefore =
    asPlainRecord(opts.beforeSnapshot) ??
    asPlainRecord(payloadObj.beforeSnapshot) ??
    asPlainRecord(payloadObj.previousState) ??
    asPlainRecord(payloadObj.before) ??
    {};
  const cleanBefore = scrubJsonValue(rawBefore);

  const explicitReversible =
    typeof payloadObj.reversible === "boolean" ? payloadObj.reversible : true;

  const rawTarget =
    opts.undoTarget !== undefined
      ? opts.undoTarget.trim()
      : typeof payloadObj.undoTarget === "string"
        ? payloadObj.undoTarget.trim()
        : typeof payloadObj.rollbackUrl === "string"
          ? payloadObj.rollbackUrl.trim()
          : "";
  const cleanUndoTarget = scrubSecrets(rawTarget);
  const undoMethod = normalizeUndoMethod(payloadObj.undoMethod);

  const explicitUndoPayload =
    asPlainRecord(opts.undoPayload) ?? asPlainRecord(payloadObj.undoPayload);
  const cleanTitle = scrubSecrets(action.title);
  const cleanItemId = scrubSecrets(action.itemId);

  const synthesizedPayload: Record<string, unknown> = explicitUndoPayload
    ? scrubJsonValue(explicitUndoPayload)
    : {
        action: "revert",
        originalActionId: action.id,
        itemId: cleanItemId,
        restore: cleanBefore,
        ...(action.kind === "slack_message" || action.kind === "teams_message"
          ? { text: `Reverted action ${action.id} (${cleanTitle}).` }
          : {}),
      };

  const nowMs = opts.nowMs ?? Date.now();
  const executedAt = new Date(nowMs).toISOString();
  const rawVerifyMins = opts.verifyAfterMinutes ?? DEFAULT_VERIFY_AFTER_MINUTES;
  const verifyAfterMinutes =
    Number.isFinite(rawVerifyMins) && rawVerifyMins >= 0
      ? Math.round(rawVerifyMins)
      : DEFAULT_VERIFY_AFTER_MINUTES;
  const verifyDueAt = new Date(nowMs + verifyAfterMinutes * 60_000).toISOString();

  return {
    actionId: action.id,
    itemId: cleanItemId,
    kind: action.kind,
    title: cleanTitle,
    executedAt,
    reversible: explicitReversible,
    undoTarget: cleanUndoTarget,
    undoMethod,
    ...(typeof payloadObj.authEnvVar === "string" && payloadObj.authEnvVar.trim()
      ? { authEnvVar: scrubSecrets(payloadObj.authEnvVar.trim()) }
      : {}),
    beforeSnapshot: cleanBefore,
    undoPayload: synthesizedPayload,
    undoStatus: explicitReversible ? "available" : "not_reversible",
    verifyAfterMinutes,
    verifyDueAt,
    verificationStatus:
      action.status === "dismissed" || action.status === "failed" ? "skipped" : "pending",
  };
}

/**
 * Captures a pre-action state snapshot and reversible rollback payload into
 * SQLite kv_state ("action_undo_ledger_v1", capped at 200 entries) and schedules
 * a post-action verification check (default 240 minutes = 4 hours).
 */
export function captureActionUndoSnapshot(opts: {
  dbPath: string;
  action: StagedActionRecord;
  beforeSnapshot?: Record<string, unknown>;
  undoTarget?: string;
  undoPayload?: Record<string, unknown>;
  verifyAfterMinutes?: number;
}): ActionUndoRecord {
  const record = buildSynthesizedRecord({
    action: opts.action,
    beforeSnapshot: opts.beforeSnapshot,
    undoTarget: opts.undoTarget,
    undoPayload: opts.undoPayload,
    verifyAfterMinutes: opts.verifyAfterMinutes,
  });

  const db = new AgentDatabase(opts.dbPath);
  try {
    const existing = readUndoLedgerFromDb(db);
    const updated = [
      record,
      ...existing.filter((entry) => entry.actionId !== record.actionId),
    ].slice(0, MAX_UNDO_LEDGER_RECORDS);
    writeUndoLedgerToDb(db, updated);
  } finally {
    db.close();
  }

  return record;
}

/**
 * Reverts a specific executed action (or the most recent reversible executed action when
 * actionId is omitted), enforcing Emergency Lockdown and SSRF network guards, preventing
 * double-undo, updating the StagedActionRecord, and appending a security audit event.
 */
export async function undoExecutedAction(opts: {
  dbPath: string;
  repoDir?: string;
  actionId?: string;
  actor: string;
  dryRun?: boolean;
}): Promise<{ ok: boolean; record?: ActionUndoRecord; message: string }> {
  const adjacentConfigPath = path.resolve(path.dirname(opts.dbPath), "..", "agent.config.env");
  const cfgMap = fs.existsSync(adjacentConfigPath)
    ? parseEnvFileContent(fs.readFileSync(adjacentConfigPath, "utf8"))
    : undefined;
  assertNotInEmergencyLockdown(
    `action undo${opts.actionId ? ` (${opts.actionId})` : ""}`,
    cfgMap,
  );

  const actor = scrubSecrets(opts.actor.trim() || "operator");
  const requestedId = opts.actionId?.trim();

  const dbInitial = new AgentDatabase(opts.dbPath);
  let ledger: ActionUndoRecord[] = [];
  let target: ActionUndoRecord | undefined;
  try {
    ledger = readUndoLedgerFromDb(dbInitial);
    if (requestedId) {
      target = ledger.find((r) => r.actionId === requestedId);
      if (!target) {
        const stagedFallback = dbInitial.getStagedAction(requestedId);
        if (stagedFallback && stagedFallback.status === "executed") {
          target = buildSynthesizedRecord({ action: stagedFallback });
          ledger = [target, ...ledger].slice(0, MAX_UNDO_LEDGER_RECORDS);
          writeUndoLedgerToDb(dbInitial, ledger);
        }
      }
    } else {
      target = ledger.find((r) => r.undoStatus === "available" && r.reversible);
    }
  } finally {
    dbInitial.close();
  }

  if (!target) {
    return {
      ok: false,
      message: requestedId
        ? `Action "${scrubSecrets(requestedId)}" was not found in the undo ledger.`
        : "No reversible executed actions are currently available to undo.",
    };
  }

  if (target.undoStatus === "undone") {
    return {
      ok: false,
      record: target,
      message: `Action ${target.actionId} (${target.title}) was already undone${target.undoneAt ? ` at ${target.undoneAt}` : ""}.`,
    };
  }

  if (!target.reversible || target.undoStatus === "not_reversible") {
    return {
      ok: false,
      record: target,
      message: `Action ${target.actionId} (${target.title}) is marked not reversible and requires manual remediation.`,
    };
  }

  const trimmedTarget = target.undoTarget.trim();
  const hasUrlScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmedTarget);
  let rollbackReceipt = "";

  if (trimmedTarget && hasUrlScheme && !opts.dryRun) {
    const safeUrl = assertSafeExternalUrl(trimmedTarget);
    const bodyPayload = scrubJsonValue(target.undoPayload);
    const repoDirForAuth = opts.repoDir
      ? path.resolve(opts.repoDir)
      : path.resolve(path.dirname(opts.dbPath), "..");

    try {
      const resp = await withResolvedCmsAuthHeaders(
        repoDirForAuth,
        target.authEnvVar,
        async (authHeaders) =>
          safeExternalFetch(safeUrl.toString(), {
            method: target.undoMethod,
            headers: { "Content-Type": "application/json", ...authHeaders },
            body: JSON.stringify(bodyPayload),
            signal: AbortSignal.timeout(15_000),
          }),
      );

      if (!resp.ok) {
        const failReason = `Rollback HTTP ${resp.status} from ${safeUrl.origin}${safeUrl.pathname}`;
        const failedRecord: ActionUndoRecord = {
          ...target,
          undoStatus: "failed",
          undoResult: scrubSecrets(failReason),
        };
        const dbFail = new AgentDatabase(opts.dbPath);
        try {
          const freshLedger = readUndoLedgerFromDb(dbFail);
          const nextLedger = freshLedger.map((r) =>
            r.actionId === failedRecord.actionId ? failedRecord : r,
          );
          writeUndoLedgerToDb(dbFail, nextLedger);
          dbFail.appendSecurityAuditEvent({
            eventType: "action_undo_failed",
            actor,
            summary: `Rollback failed for action ${failedRecord.actionId} (${failedRecord.title}): ${failReason}`,
            metadata: {
              actionId: failedRecord.actionId,
              itemId: failedRecord.itemId,
              status: resp.status,
            },
          });
        } finally {
          dbFail.close();
        }
        return {
          ok: false,
          record: failedRecord,
          message: `Failed to undo ${failedRecord.actionId} (${failedRecord.title}): ${failReason}.`,
        };
      }

      rollbackReceipt = `Rolled back via ${target.undoMethod} ${safeUrl.origin}${safeUrl.pathname} -> HTTP ${resp.status}`;
    } catch (err) {
      const errDetail = scrubSecrets(err instanceof Error ? err.message : String(err));
      const failedRecord: ActionUndoRecord = {
        ...target,
        undoStatus: "failed",
        undoResult: `Rollback request error: ${errDetail}`,
      };
      const dbErr = new AgentDatabase(opts.dbPath);
      try {
        const freshLedger = readUndoLedgerFromDb(dbErr);
        const nextLedger = freshLedger.map((r) =>
          r.actionId === failedRecord.actionId ? failedRecord : r,
        );
        writeUndoLedgerToDb(dbErr, nextLedger);
        dbErr.appendSecurityAuditEvent({
          eventType: "action_undo_failed",
          actor,
          summary: `Rollback network error for action ${failedRecord.actionId}: ${errDetail}`,
          metadata: {
            actionId: failedRecord.actionId,
            itemId: failedRecord.itemId,
          },
        });
      } finally {
        dbErr.close();
      }
      return {
        ok: false,
        record: failedRecord,
        message: `Failed to undo ${failedRecord.actionId} (${failedRecord.title}): ${errDetail}.`,
      };
    }
  } else {
    rollbackReceipt = opts.dryRun
      ? `Dry-run rollback simulated for ${target.actionId} by ${actor}`
      : `Local rollback receipt recorded for ${target.actionId} by ${actor}`;
  }

  const nowIso = new Date().toISOString();
  const updatedRecord: ActionUndoRecord = {
    ...target,
    undoStatus: "undone",
    undoneAt: nowIso,
    undoneBy: actor,
    undoResult: scrubSecrets(rollbackReceipt),
    verificationStatus:
      target.verificationStatus === "pending" ? "skipped" : target.verificationStatus,
    verificationSummary:
      target.verificationStatus === "pending"
        ? `Verification skipped because ${target.actionId} was undone by ${actor}.`
        : target.verificationSummary,
  };

  let resolvedRunIdForTelemetry = "latest";
  const dbCommit = new AgentDatabase(opts.dbPath);
  try {
    const freshLedger = readUndoLedgerFromDb(dbCommit);
    const existsInFresh = freshLedger.some((r) => r.actionId === updatedRecord.actionId);
    const nextLedger = existsInFresh
      ? freshLedger.map((r) => (r.actionId === updatedRecord.actionId ? updatedRecord : r))
      : [updatedRecord, ...freshLedger].slice(0, MAX_UNDO_LEDGER_RECORDS);
    writeUndoLedgerToDb(dbCommit, nextLedger);

    const staged = dbCommit.getStagedAction(updatedRecord.actionId);
    if (staged) {
      resolvedRunIdForTelemetry = staged.runId || "latest";
      const priorResult = staged.executionResult?.trim();
      const combinedResult = priorResult
        ? `${priorResult} | Undone by ${actor} at ${nowIso}: ${rollbackReceipt}`
        : `Undone by ${actor} at ${nowIso}: ${rollbackReceipt}`;
      dbCommit.upsertStagedAction({
        ...staged,
        updatedAt: nowIso,
        executionResult: scrubSecrets(combinedResult),
      });
    }

    const actionForEval: StagedActionRecord = staged ?? {
      id: updatedRecord.actionId,
      runId: resolvedRunIdForTelemetry,
      itemId: updatedRecord.itemId,
      createdAt: updatedRecord.executedAt || nowIso,
      updatedAt: nowIso,
      status: "executed",
      kind: updatedRecord.kind,
      title: updatedRecord.title,
      rationale: updatedRecord.undoResult ?? "Undone by operator",
      target: updatedRecord.undoTarget,
      payload: updatedRecord.beforeSnapshot,
    };
    captureGoldenEvalCaseFromAction({
      db: dbCommit,
      action: actionForEval,
      capturedFrom: "action-undone",
      actor,
      nowIso,
    });

    dbCommit.appendSecurityAuditEvent({
      eventType: "action_undone",
      actor,
      summary: `Undid action ${updatedRecord.actionId} (${updatedRecord.title})`,
      metadata: {
        actionId: updatedRecord.actionId,
        itemId: updatedRecord.itemId,
        kind: updatedRecord.kind,
        dryRun: Boolean(opts.dryRun),
        undoResult: updatedRecord.undoResult ?? "",
      },
    });
  } finally {
    dbCommit.close();
  }

  await emitBestEffortFeedbackFromDbPath({
    dbPath: opts.dbPath,
    runId: resolvedRunIdForTelemetry,
    itemId: updatedRecord.itemId || updatedRecord.actionId,
    actionId: updatedRecord.actionId,
    decision: "undo",
    actor,
    comment: updatedRecord.undoResult,
  });

  return {
    ok: true,
    record: updatedRecord,
    message: `Undid action ${updatedRecord.actionId} (${updatedRecord.title}): ${updatedRecord.undoResult}.`,
  };
}

function collectLatestItemsIndex(
  db: AgentDatabase,
  candidateItemIds: Iterable<string>,
): Map<string, AgentItemRecord> {
  const byId = new Map<string, AgentItemRecord>();

  // Support optional db.listItems({ limit: 200 }) if provided by a compatible database wrapper,
  // while natively querying AgentDatabase runs and item history.
  const maybeListItems = (
    db as unknown as { listItems?: (opts?: { limit?: number }) => AgentItemRecord[] }
  ).listItems;

  if (typeof maybeListItems === "function") {
    const listed = maybeListItems.call(db, { limit: 200 });
    for (const item of listed) {
      if (item.itemId && !byId.has(item.itemId)) {
        byId.set(item.itemId, item);
      }
    }
  } else {
    const latestRun = db.getRun();
    if (latestRun) {
      const latestItems = db.queryItems({ runId: latestRun.runId }).slice(0, 200);
      for (const item of latestItems) {
        if (item.itemId && !byId.has(item.itemId)) {
          byId.set(item.itemId, item);
        }
      }
    }
  }

  for (const itemId of candidateItemIds) {
    if (!itemId || byId.has(itemId)) continue;
    const history = db.getItemHistory(itemId, 5);
    if (history.length > 0) {
      const sorted = [...history].sort((a, b) => {
        const tsA = Date.parse(a.updatedAt);
        const tsB = Date.parse(b.updatedAt);
        if (Number.isFinite(tsA) && Number.isFinite(tsB) && tsA !== tsB) {
          return tsB - tsA;
        }
        return 0;
      });
      const newest = sorted[0];
      if (newest) {
        byId.set(itemId, newest);
      }
    }
  }

  return byId;
}

function isItemResolvedViaAnnotation(db: AgentDatabase, itemId: string): boolean {
  if (!itemId) return false;
  const annotations = db.listAnnotations("item", itemId, 10);
  for (const ann of annotations) {
    const payload = asPlainRecord(ann.payload);
    if (!payload) continue;
    const statusVal = typeof payload.status === "string" ? payload.status.trim().toLowerCase() : "";
    if (RESOLVED_ITEM_STATUSES.has(statusVal) || payload.resolved === true) {
      return true;
    }
  }
  return false;
}

function formatMetricSnippet(raw: Record<string, unknown>): string {
  const parts: string[] = [];
  if (typeof raw.impressions === "number" && Number.isFinite(raw.impressions)) {
    parts.push(`impressions=${raw.impressions}`);
  }
  if (typeof raw.health === "string" && raw.health.trim()) {
    parts.push(`health=${raw.health.trim()}`);
  }
  if (typeof raw.errorRate === "number" && Number.isFinite(raw.errorRate)) {
    parts.push(`errorRate=${raw.errorRate}`);
  }
  return parts.length > 0 ? `, ${parts.join(", ")}` : "";
}

function evaluatePostActionOutcome(opts: {
  record: ActionUndoRecord;
  latestItem: AgentItemRecord | undefined;
  resolvedViaAnnotation: boolean;
}): { status: "verified" | "degraded"; message: string } {
  const { record, latestItem, resolvedViaAnnotation } = opts;
  const itemLabel = record.itemId || record.actionId;

  if (!latestItem) {
    return {
      status: "verified",
      message: resolvedViaAnnotation
        ? `Outcome verified for ${itemLabel}: marked resolved by operator after ${record.actionId}.`
        : `Outcome verified for ${itemLabel}: item cleared with zero active critical or stalled signals after ${record.actionId}.`,
    };
  }

  const normStatus = latestItem.status.trim().toLowerCase();
  const raw = asPlainRecord(latestItem.raw) ?? {};
  const rawHealth = typeof raw.health === "string" ? raw.health.trim().toLowerCase() : "";
  const rawStalledFlag =
    raw.stalled === true ||
    raw.impressionsStalled === true ||
    DEGRADED_ITEM_STATUSES.has(rawHealth);

  const currImpressions =
    typeof raw.impressions === "number" && Number.isFinite(raw.impressions)
      ? raw.impressions
      : undefined;
  const prevImpressions =
    typeof record.beforeSnapshot.impressions === "number" &&
    Number.isFinite(record.beforeSnapshot.impressions)
      ? record.beforeSnapshot.impressions
      : undefined;
  const impressionsStalled =
    currImpressions !== undefined &&
    currImpressions <= 0 &&
    (prevImpressions === undefined || prevImpressions > 0) &&
    raw.expectedZeroImpressions !== true;

  const isResolved = RESOLVED_ITEM_STATUSES.has(normStatus) || resolvedViaAnnotation;
  const metricSuffix = formatMetricSnippet(raw);

  if (DEGRADED_ITEM_STATUSES.has(normStatus) || rawStalledFlag || impressionsStalled) {
    const reason = DEGRADED_ITEM_STATUSES.has(normStatus)
      ? `status is ${normStatus}`
      : impressionsStalled
        ? `impressions stalled at ${currImpressions}`
        : `health reported ${rawHealth || "stalled"}`;
    return {
      status: "degraded",
      message: scrubSecrets(
        `Outcome degraded for ${itemLabel} after ${record.actionId}: ${reason} (priority=${latestItem.priority}${metricSuffix}).`,
      ),
    };
  }

  if (latestItem.priority === "critical" && !isResolved) {
    return {
      status: "degraded",
      message: scrubSecrets(
        `Outcome degraded for ${itemLabel} after ${record.actionId}: item remains critical (status=${latestItem.status || "open"}${metricSuffix}).`,
      ),
    };
  }

  const beforePriority =
    typeof record.beforeSnapshot.priority === "string"
      ? record.beforeSnapshot.priority.trim().toLowerCase()
      : "";

  if (isResolved) {
    return {
      status: "verified",
      message: scrubSecrets(
        `Outcome verified for ${itemLabel} after ${record.actionId}: item resolved (status=${latestItem.status || "resolved"}, priority=${latestItem.priority}${metricSuffix}).`,
      ),
    };
  }

  if (
    (beforePriority === "critical" && latestItem.priority !== "critical") ||
    (beforePriority === "high" &&
      (latestItem.priority === "medium" || latestItem.priority === "low"))
  ) {
    return {
      status: "verified",
      message: scrubSecrets(
        `Outcome verified for ${itemLabel} after ${record.actionId}: priority downgraded from ${beforePriority} to ${latestItem.priority} (status=${latestItem.status || "active"}${metricSuffix}).`,
      ),
    };
  }

  return {
    status: "verified",
    message: scrubSecrets(
      `Outcome verified for ${itemLabel} after ${record.actionId}: health steady without stall (status=${latestItem.status || "active"}, priority=${latestItem.priority}${metricSuffix}).`,
    ),
  };
}

/**
 * Evaluates pending executed actions whose verification window has elapsed (or immediately
 * when forceNow is true) against the latest AgentItemRecord state, marking each action
 * "verified" or "degraded" and recording audit alerts on degraded outcomes.
 */
export function runPostActionVerificationPass(opts: {
  dbPath: string;
  forceNow?: boolean;
  nowMs?: number;
}): {
  checkedCount: number;
  verifiedCount: number;
  degradedCount: number;
  receipts: Array<{
    actionId: string;
    itemId: string;
    status: "verified" | "degraded";
    message: string;
  }>;
} {
  const resolvedPath = path.resolve(opts.dbPath);
  if (!fs.existsSync(resolvedPath)) {
    return {
      checkedCount: 0,
      verifiedCount: 0,
      degradedCount: 0,
      receipts: [],
    };
  }

  const nowMs = opts.nowMs ?? Date.now();
  const verifiedIso = new Date(nowMs).toISOString();

  const db = new AgentDatabase(resolvedPath);
  try {
    const ledger = readUndoLedgerFromDb(db);
    const dueIndices: number[] = [];
    const candidateItemIds = new Set<string>();

    for (let i = 0; i < ledger.length; i += 1) {
      const rec = ledger[i];
      if (!rec) continue;
      if (rec.undoStatus === "undone" || rec.verificationStatus !== "pending") {
        continue;
      }
      const dueMs = Date.parse(rec.verifyDueAt);
      const isDue = Boolean(opts.forceNow) || !Number.isFinite(dueMs) || nowMs >= dueMs;
      if (isDue) {
        dueIndices.push(i);
        if (rec.itemId) {
          candidateItemIds.add(rec.itemId);
        }
      }
    }

    if (dueIndices.length === 0) {
      return {
        checkedCount: 0,
        verifiedCount: 0,
        degradedCount: 0,
        receipts: [],
      };
    }

    const itemsById = collectLatestItemsIndex(db, candidateItemIds);
    const receipts: Array<{
      actionId: string;
      itemId: string;
      status: "verified" | "degraded";
      message: string;
    }> = [];
    let verifiedCount = 0;
    let degradedCount = 0;

    for (const idx of dueIndices) {
      const rec = ledger[idx];
      if (!rec) continue;

      const latestItem = rec.itemId ? itemsById.get(rec.itemId) : undefined;
      const resolvedViaAnnotation = rec.itemId
        ? isItemResolvedViaAnnotation(db, rec.itemId)
        : false;
      const verdict = evaluatePostActionOutcome({
        record: rec,
        latestItem,
        resolvedViaAnnotation,
      });

      ledger[idx] = {
        ...rec,
        verificationStatus: verdict.status,
        verifiedAt: verifiedIso,
        verificationSummary: verdict.message,
      };

      if (verdict.status === "verified") {
        verifiedCount += 1;
      } else {
        degradedCount += 1;
        db.appendSecurityAuditEvent({
          eventType: "post_action_verification_degraded",
          actor: "outcome-verifier",
          summary: verdict.message,
          metadata: {
            actionId: rec.actionId,
            itemId: rec.itemId,
            kind: rec.kind,
          },
        });
      }

      receipts.push({
        actionId: rec.actionId,
        itemId: rec.itemId,
        status: verdict.status,
        message: verdict.message,
      });
    }

    writeUndoLedgerToDb(db, ledger);

    return {
      checkedCount: receipts.length,
      verifiedCount,
      degradedCount,
      receipts,
    };
  } finally {
    db.close();
  }
}

/**
 * Returns the stored action undo and outcome verification ledger from SQLite kv_state.
 */
export function listActionUndoRecords(dbPath: string): ActionUndoRecord[] {
  const resolved = path.resolve(dbPath);
  if (!fs.existsSync(resolved)) {
    return [];
  }
  const db = new AgentDatabase(resolved);
  try {
    return readUndoLedgerFromDb(db);
  } finally {
    db.close();
  }
}
