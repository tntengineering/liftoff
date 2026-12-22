import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type BatchItemInput,
  type JsonSchema,
  MockSubscriptionCliExecutor,
  ProcessSubscriptionCliExecutor,
  runStructuredBatchStep,
  type SubscriptionCliExecutor,
} from "../cli-runner/index.ts";
import type { AgentConfig, CliProvider } from "../config.ts";
import { scrubJsonValue, scrubSecrets } from "../security/redact.ts";
import {
  AgentDatabase,
  type AgentItemRecord,
  type GoldenEvalCaptureSource,
  type GoldenEvalCaseRecord,
  type LearnedRuleRecord,
  type StagedActionRecord,
} from "../storage/db.ts";
import { type RawSignalItem, renderSignalPacket } from "./collector.ts";
import { slimSignalBatchForPrompt } from "./context-slimmer.ts";
import { buildEffectiveRubricAndContext } from "./memory.ts";

interface EvalOutputRecord {
  id: string;
  priority: "critical" | "high" | "medium" | "low";
  action_required: boolean;
  owner: string;
  next_step: string;
  summary: string;
  citations: string[];
}

const EVAL_ITEM_SCHEMA: JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id", "priority", "action_required", "owner", "next_step", "summary", "citations"],
  properties: {
    id: { type: "string", minLength: 1 },
    priority: { type: "string", enum: ["critical", "high", "medium", "low"] },
    action_required: { type: "boolean" },
    owner: { type: "string" },
    next_step: { type: "string" },
    summary: { type: "string", minLength: 1 },
    citations: {
      type: "array",
      items: { type: "string" },
    },
  },
};

export interface GoldenEvalCaseDiff {
  caseId: string;
  itemId: string;
  title: string;
  capturedFrom: GoldenEvalCaptureSource;
  passed: boolean;
  expectedActionRequired: boolean;
  actualActionRequired: boolean;
  expectedPriority?: AgentItemRecord["priority"];
  actualPriority: AgentItemRecord["priority"];
  expectedOwner?: string;
  actualOwner: string;
  reasons: string[];
}

export interface GoldenEvalSuiteReport {
  mode: "cli" | "heuristic";
  cli: string;
  model?: string;
  rubricPath: string;
  totalCases: number;
  passedCases: number;
  failedCases: number;
  passRate: number;
  minPassRate: number;
  falsePositives: number;
  falseNegatives: number;
  priorityMismatches: number;
  ownerMismatches: number;
  urgentRecall: number;
  passed: boolean;
  cases: GoldenEvalCaseDiff[];
}

function synthesizeSignalFromItemOrFallback(opts: {
  itemId: string;
  latestItem?: AgentItemRecord;
  fallbackTitle: string;
  fallbackSource: string;
  fallbackText: string;
  timestampIso: string;
}): RawSignalItem {
  const rawObj =
    opts.latestItem?.raw && typeof opts.latestItem.raw === "object" ? opts.latestItem.raw : {};
  if (typeof rawObj.id === "string" && Array.isArray(rawObj.evidence) && rawObj.evidence.length > 0) {
    return scrubJsonValue(rawObj as unknown as RawSignalItem);
  }
  return scrubJsonValue({
    id: opts.itemId,
    title: opts.latestItem?.title || opts.fallbackTitle || opts.itemId,
    source: opts.latestItem?.source || opts.fallbackSource || "captured-feedback",
    status: opts.latestItem?.status || "open",
    updatedAt: opts.latestItem?.updatedAt || opts.timestampIso,
    ...(opts.latestItem?.owner ? { ownerHint: opts.latestItem.owner } : {}),
    evidence: [
      {
        id: "ev-captured-1",
        timestamp: opts.latestItem?.updatedAt || opts.timestampIso,
        author: "system",
        text: opts.latestItem?.summary || opts.fallbackText || opts.fallbackTitle,
      },
    ],
  });
}

export function captureGoldenEvalCaseFromAction(opts: {
  db: AgentDatabase;
  action: StagedActionRecord;
  capturedFrom: "action-dismissed" | "action-undone";
  actor: string;
  note?: string;
  nowIso?: string;
}): GoldenEvalCaseRecord {
  const { db, action, capturedFrom, actor } = opts;
  const nowIso = opts.nowIso ?? new Date().toISOString();
  const itemId = action.itemId || action.id;
  const latestItem = action.itemId ? db.getLatestItem(action.itemId) : undefined;
  const signal = synthesizeSignalFromItemOrFallback({
    itemId,
    latestItem,
    fallbackTitle: action.title,
    fallbackSource: action.kind,
    fallbackText: action.rationale || action.title,
    timestampIso: nowIso,
  });

  const record: GoldenEvalCaseRecord = {
    id: `eval-${capturedFrom === "action-dismissed" ? "dismiss" : "undo"}-${itemId}`,
    itemId,
    title: signal.title,
    source: signal.source,
    signalJson: JSON.stringify(signal),
    expectedActionRequired: false,
    expectedPriority: "low",
    capturedFrom,
    notes: scrubSecrets(
      opts.note ??
        (capturedFrom === "action-dismissed"
          ? `Operator ${actor} dismissed staged action ${action.id} (${action.title}) as non-actionable.`
          : `Operator ${actor} rolled back executed action ${action.id} (${action.title}).`),
    ),
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  db.upsertEvalCase(record);
  return record;
}

export function captureGoldenEvalCaseFromDbPath(opts: {
  dbPath: string;
  action: StagedActionRecord;
  capturedFrom: "action-dismissed" | "action-undone";
  actor: string;
  note?: string;
}): GoldenEvalCaseRecord | undefined {
  try {
    const db = new AgentDatabase(opts.dbPath);
    try {
      return captureGoldenEvalCaseFromAction({
        db,
        action: opts.action,
        capturedFrom: opts.capturedFrom,
        actor: opts.actor,
        note: opts.note,
      });
    } finally {
      db.close();
    }
  } catch {
    return undefined;
  }
}

export function syncGoldenEvalCasesFromHistory(db: AgentDatabase): {
  capturedCount: number;
  totalCases: number;
} {
  let capturedCount = 0;
  const existingIds = new Set(db.listEvalCases(500).map((c) => c.id));

  // 1. Backfill from dismissed staged actions
  const dismissedActions = db.listStagedActions({ status: "dismissed", limit: 200 });
  for (const act of dismissedActions) {
    const candidateId = `eval-dismiss-${act.itemId || act.id}`;
    if (!existingIds.has(candidateId)) {
      captureGoldenEvalCaseFromAction({
        db,
        action: act,
        capturedFrom: "action-dismissed",
        actor: act.decidedBy ?? "operator",
        nowIso: act.updatedAt,
      });
      existingIds.add(candidateId);
      capturedCount += 1;
    }
  }

  // 2. Backfill from undone actions in kv_state undo ledger
  const rawUndoLedger = db.getState<unknown>("action_undo_ledger_v1");
  const undoEntries: Array<Record<string, unknown>> = Array.isArray(rawUndoLedger)
    ? (rawUndoLedger as Array<Record<string, unknown>>)
    : rawUndoLedger &&
        typeof rawUndoLedger === "object" &&
        Array.isArray((rawUndoLedger as { records?: unknown[] }).records)
      ? ((rawUndoLedger as { records: Array<Record<string, unknown>> }).records ?? [])
      : [];
  for (const u of undoEntries) {
    if (u.undoStatus !== "undone") continue;
    const actionId = String(u.actionId ?? "");
    const itemId = String(u.itemId ?? "") || actionId;
    if (!itemId) continue;
    const candidateId = `eval-undo-${itemId}`;
    if (existingIds.has(candidateId)) continue;
    const staged = actionId ? db.getStagedAction(actionId) : undefined;
    const syntheticAction: StagedActionRecord = staged ?? {
      id: actionId || `act-${itemId}`,
      runId: "historical",
      itemId,
      createdAt: String(u.executedAt ?? new Date().toISOString()),
      updatedAt: String(u.undoneAt ?? new Date().toISOString()),
      status: "executed",
      kind: "webhook_post",
      title: String(u.title ?? itemId),
      rationale: String(u.undoResult ?? "Rolled back by operator"),
      target: "",
      payload: {},
    };
    captureGoldenEvalCaseFromAction({
      db,
      action: syntheticAction,
      capturedFrom: "action-undone",
      actor: String(u.undoneBy ?? "operator"),
      nowIso: String(u.undoneAt ?? new Date().toISOString()),
    });
    existingIds.add(candidateId);
    capturedCount += 1;
  }

  // 3. Backfill from item_override annotations
  const itemOverrides = db
    .listAnnotations("item", undefined, 200)
    .filter((a) => a.formKind === "item_override");
  for (const ann of itemOverrides) {
    const candidateId = `eval-override-${ann.targetId}`;
    if (existingIds.has(candidateId)) continue;
    const latestItem = db.getLatestItem(ann.targetId);
    const signal = synthesizeSignalFromItemOrFallback({
      itemId: ann.targetId,
      latestItem,
      fallbackTitle: ann.targetId,
      fallbackSource: "operator-override",
      fallbackText: ann.note || ann.targetId,
      timestampIso: ann.createdAt,
    });
    const prio =
      typeof ann.payload.priority === "string" &&
      (ann.payload.priority === "critical" ||
        ann.payload.priority === "high" ||
        ann.payload.priority === "medium" ||
        ann.payload.priority === "low")
        ? ann.payload.priority
        : undefined;
    const expectedActionRequired =
      typeof ann.payload.actionRequired === "boolean"
        ? ann.payload.actionRequired
        : prio === "critical" || prio === "high";
    const expectedOwner =
      typeof ann.payload.owner === "string" && ann.payload.owner.trim()
        ? ann.payload.owner.trim()
        : undefined;
    db.upsertEvalCase({
      id: candidateId,
      itemId: ann.targetId,
      title: signal.title,
      source: signal.source,
      signalJson: JSON.stringify(signal),
      expectedActionRequired,
      expectedPriority: prio,
      expectedOwner,
      capturedFrom: "item-override",
      notes: ann.note || `Captured from item_override by ${ann.authorEmail}`,
      createdAt: ann.createdAt,
      updatedAt: ann.createdAt,
    });
    existingIds.add(candidateId);
    capturedCount += 1;
  }

  return {
    capturedCount,
    totalCases: db.listEvalCases(500).length,
  };
}

export function addManualGoldenEvalCase(
  db: AgentDatabase,
  input: {
    id?: string;
    itemId: string;
    title: string;
    source?: string;
    evidenceText: string;
    expectedActionRequired: boolean;
    expectedPriority?: AgentItemRecord["priority"];
    expectedOwner?: string;
    notes?: string;
  },
): GoldenEvalCaseRecord {
  const nowIso = new Date().toISOString();
  const caseId = input.id?.trim() || `eval-manual-${input.itemId.trim()}`;
  const signal: RawSignalItem = scrubJsonValue({
    id: input.itemId.trim(),
    title: input.title.trim(),
    source: (input.source ?? "manual-eval").trim(),
    status: "open",
    updatedAt: nowIso,
    ...(input.expectedOwner ? { ownerHint: input.expectedOwner } : {}),
    evidence: [
      {
        id: "ev-manual-1",
        timestamp: nowIso,
        author: "eval-suite",
        text: input.evidenceText.trim(),
      },
    ],
  });
  const record: GoldenEvalCaseRecord = {
    id: caseId,
    itemId: signal.id,
    title: signal.title,
    source: signal.source,
    signalJson: JSON.stringify(signal),
    expectedActionRequired: input.expectedActionRequired,
    expectedPriority: input.expectedPriority,
    expectedOwner: input.expectedOwner?.trim() || undefined,
    capturedFrom: "manual",
    notes: scrubSecrets(input.notes ?? "Added via liftoff eval add"),
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  db.upsertEvalCase(record);
  return record;
}

function parseSignalFromCase(c: GoldenEvalCaseRecord): RawSignalItem {
  try {
    const parsed = JSON.parse(c.signalJson) as RawSignalItem;
    if (parsed && typeof parsed.id === "string" && Array.isArray(parsed.evidence)) {
      return parsed;
    }
  } catch {
    // Fallback below
  }
  return {
    id: c.itemId,
    title: c.title,
    source: c.source || "eval",
    status: "open",
    updatedAt: c.updatedAt,
    evidence: [
      {
        id: "ev-fallback-1",
        timestamp: c.updatedAt,
        author: "eval",
        text: c.notes || c.title,
      },
    ],
  };
}

function evaluateSignalHeuristically(
  sig: RawSignalItem,
  rubricAndRulesText: string,
  activeRules: LearnedRuleRecord[],
): EvalOutputRecord {
  const packetLower = `${sig.title} ${sig.source} ${sig.evidence.map((e) => e.text).join(" ")}`.toLowerCase();
  let priority: AgentItemRecord["priority"] = "medium";
  let actionRequired = false;
  let owner = sig.ownerHint || "on-call";

  if (/urgent|outage|incident|breach|p1|critical|fail|sev1|down/i.test(packetLower)) {
    priority = "critical";
    actionRequired = true;
  } else if (/high|regression|blocked|stale|anomaly|spike/i.test(packetLower)) {
    priority = "high";
    actionRequired = true;
  }

  // Apply explicit suppress / escalate / routing cues from active learned rules AND rubric lines
  const candidateRuleLines = [
    ...activeRules.map((r) => r.ruleText),
    ...rubricAndRulesText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith("-") || l.startsWith("*") || /^\d+\./.test(l)),
  ];

  for (const ruleLine of candidateRuleLines) {
    const lowerRule = ruleLine.toLowerCase();
    const keywords = (lowerRule.match(/[a-z0-9]{4,24}/g) ?? []).filter(
      (w) =>
        ![
          "never",
          "always",
          "ignore",
          "suppress",
          "skip",
          "flag",
          "escalate",
          "urgent",
          "critical",
          "high",
          "medium",
          "routine",
          "priority",
          "action",
          "items",
          "signals",
          "alerts",
          "route",
          "assign",
          "when",
          "from",
          "with",
          "under",
          "over",
        ].includes(w),
    );
    if (keywords.length === 0) continue;
    const matchedKeywords = keywords.filter((kw) => packetLower.includes(kw));
    if (matchedKeywords.length === 0) continue;

    const ownerMatch = ruleLine.match(/@([A-Za-z0-9_.-]+)/);
    const cleanedOwner = ownerMatch?.[1]?.replace(/[.,;:!?-]+$/g, "");
    if (cleanedOwner) {
      owner = `@${cleanedOwner}`;
    }

    if (/\b(?:ignore|suppress|skip|never\s+flag|stop\s+flagging|non-actionable|low\s+priority|routine)\b/i.test(ruleLine)) {
      actionRequired = false;
      priority = "low";
    } else if (/\b(?:always\s+escalate|always\s+flag|critical|urgent|immediately|page)\b/i.test(ruleLine)) {
      actionRequired = true;
      if (priority !== "critical") {
        priority = /\bcritical|urgent|p1\b/i.test(ruleLine) ? "critical" : "high";
      }
    }
  }

  return {
    id: sig.id,
    priority,
    action_required: actionRequired,
    owner,
    next_step: actionRequired ? "Investigate and remediate." : "No operator action required.",
    summary: `Evaluated ${sig.id} (${priority}).`,
    citations: sig.evidence.slice(0, 1).map((e) => e.id),
  };
}

export async function runGoldenEvalSuite(opts: {
  db: AgentDatabase;
  config: AgentConfig;
  mode?: "cli" | "heuristic";
  cliOverride?: CliProvider;
  modelOverride?: string;
  rubricPathOverride?: string;
  minPassRate?: number;
  strictUrgentRecall?: boolean;
  executor?: SubscriptionCliExecutor;
}): Promise<GoldenEvalSuiteReport> {
  const { db, config } = opts;
  const evalMode = opts.mode ?? "cli";
  const targetCli = opts.cliOverride ?? config.cli;
  const targetModel = opts.modelOverride ?? config.model;
  const rubricPath = opts.rubricPathOverride
    ? path.resolve(opts.rubricPathOverride)
    : config.rubricPath;
  const minPassRate =
    opts.minPassRate !== undefined && Number.isFinite(opts.minPassRate)
      ? Math.max(0, Math.min(1, opts.minPassRate))
      : 0.85;
  const strictUrgentRecall = opts.strictUrgentRecall ?? true;

  const baseRubric = fs.existsSync(rubricPath)
    ? fs.readFileSync(rubricPath, "utf8")
    : "Evaluate each item priority, owner, next_step, and summary grounded in evidence.";

  const evalCases = db.listEvalCases(200);
  if (evalCases.length === 0) {
    return {
      mode: evalMode,
      cli: evalMode === "heuristic" ? "heuristic" : targetCli,
      model: targetModel,
      rubricPath,
      totalCases: 0,
      passedCases: 0,
      failedCases: 0,
      passRate: 1,
      minPassRate,
      falsePositives: 0,
      falseNegatives: 0,
      priorityMismatches: 0,
      ownerMismatches: 0,
      urgentRecall: 1,
      passed: true,
      cases: [],
    };
  }

  const rawSignals = evalCases.map((c) => parseSignalFromCase(c));
  const slimmed = slimSignalBatchForPrompt(rawSignals, config.contextSlimmer);
  const memCtx = buildEffectiveRubricAndContext({
    db,
    baseRubric,
    config,
    signals: rawSignals,
  });

  const outputsByItemId = new Map<string, EvalOutputRecord>();

  if (evalMode === "heuristic") {
    const activeRules = db.listLearnedRules("active", config.memory.maxActiveLearnedRules);
    for (const sig of slimmed.items) {
      outputsByItemId.set(
        sig.id,
        evaluateSignalHeuristically(sig, baseRubric, activeRules),
      );
    }
  } else {
    const exec: SubscriptionCliExecutor =
      opts.executor ??
      (targetCli === "mock" ? new MockSubscriptionCliExecutor() : new ProcessSubscriptionCliExecutor());
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-golden-eval-"));
    const tempDb = new AgentDatabase(path.join(tmpDir, "eval-ephemeral.db"));
    try {
      const batchInputs: Array<BatchItemInput<RawSignalItem>> = slimmed.items.map((sig, idx) => ({
        id: sig.id,
        data: rawSignals[idx] ?? sig,
        renderedPacket: renderSignalPacket(sig),
      }));
      const stepRes = await runStructuredBatchStep<RawSignalItem, EvalOutputRecord>({
        stepName: "golden-eval-v1",
        rubricMarkdown: memCtx.effectiveRubric,
        items: batchInputs,
        itemSchema: EVAL_ITEM_SCHEMA,
        cli: targetCli,
        model: targetModel,
        workDir: tmpDir,
        db: tempDb,
        executor: exec,
      });
      for (const [id, out] of stepRes.outputsById.entries()) {
        outputsByItemId.set(id, out);
      }
    } finally {
      tempDb.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  let passedCases = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  let priorityMismatches = 0;
  let ownerMismatches = 0;
  let expectedUrgentTotal = 0;
  let expectedUrgentCaught = 0;
  const caseDiffs: GoldenEvalCaseDiff[] = [];

  for (const c of evalCases) {
    const out = outputsByItemId.get(c.itemId);
    const actualActionRequired = out?.action_required ?? false;
    const actualPriority = out?.priority ?? "medium";
    const actualOwner = out?.owner ?? "unassigned";
    const reasons: string[] = [];

    if (c.expectedActionRequired) {
      expectedUrgentTotal += 1;
      if (actualActionRequired) {
        expectedUrgentCaught += 1;
      }
    }

    if (actualActionRequired !== c.expectedActionRequired) {
      if (!c.expectedActionRequired && actualActionRequired) {
        falsePositives += 1;
        reasons.push("False positive: expected action_required=false, got true");
      } else {
        falseNegatives += 1;
        reasons.push("False negative: expected action_required=true, got false");
      }
    }

    if (c.expectedPriority && actualPriority !== c.expectedPriority) {
      // Only fail priority mismatch if exact priority was explicitly specified via manual/item-override,
      // or if dismissed/undone case was still marked high/critical
      const isDismissLowDefault =
        (c.capturedFrom === "action-dismissed" || c.capturedFrom === "action-undone") &&
        c.expectedPriority === "low" &&
        (actualPriority === "low" || actualPriority === "medium") &&
        !actualActionRequired;
      if (!isDismissLowDefault) {
        priorityMismatches += 1;
        reasons.push(`Priority mismatch: expected ${c.expectedPriority}, got ${actualPriority}`);
      }
    }

    if (
      c.expectedOwner &&
      actualOwner.trim().toLowerCase().replace(/^@/, "").replace(/[.,;:!?]+$/g, "") !==
        c.expectedOwner.trim().toLowerCase().replace(/^@/, "").replace(/[.,;:!?]+$/g, "")
    ) {
      ownerMismatches += 1;
      reasons.push(`Owner mismatch: expected ${c.expectedOwner}, got ${actualOwner}`);
    }

    const casePassed = reasons.length === 0;
    if (casePassed) {
      passedCases += 1;
    }

    caseDiffs.push({
      caseId: c.id,
      itemId: c.itemId,
      title: c.title,
      capturedFrom: c.capturedFrom,
      passed: casePassed,
      expectedActionRequired: c.expectedActionRequired,
      actualActionRequired,
      expectedPriority: c.expectedPriority,
      actualPriority,
      expectedOwner: c.expectedOwner,
      actualOwner,
      reasons,
    });
  }

  const totalCases = evalCases.length;
  const failedCases = totalCases - passedCases;
  const passRate = totalCases > 0 ? Math.round((passedCases / totalCases) * 1000) / 1000 : 1;
  const urgentRecall =
    expectedUrgentTotal > 0
      ? Math.round((expectedUrgentCaught / expectedUrgentTotal) * 1000) / 1000
      : 1;
  const passed =
    passRate >= minPassRate && (!strictUrgentRecall || urgentRecall >= 1);

  return {
    mode: evalMode,
    cli: evalMode === "heuristic" ? "heuristic" : targetCli,
    model: targetModel,
    rubricPath,
    totalCases,
    passedCases,
    failedCases,
    passRate,
    minPassRate,
    falsePositives,
    falseNegatives,
    priorityMismatches,
    ownerMismatches,
    urgentRecall,
    passed,
    cases: caseDiffs,
  };
}
