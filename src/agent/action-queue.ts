import crypto from "node:crypto";
import { type JsonSchema, validateJsonSchema } from "../cli-runner/schema-validator.ts";
import type { SubscriptionCliExecutor } from "../cli-runner/executor.ts";
import type { AgentConfig } from "../config.ts";
import { scrubJsonValue, scrubSecrets } from "../security/redact.ts";
import {
  AgentDatabase,
  type AgentItemRecord,
  type StagedActionKind,
  type StagedActionRecord,
} from "../storage/db.ts";
import { STORAGE_KEYS, type StorageAdapter } from "../storage/adapter.ts";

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

const BLOCKED_METADATA_HOSTS = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "metadata",
  "100.100.100.200",
]);

export function assertSafeActionTargetUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid action target URL: "${rawUrl}"`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Unsupported URL protocol "${parsed.protocol}" (only https:// or http:// allowed).`);
  }
  const host = parsed.hostname.toLowerCase();
  if (BLOCKED_METADATA_HOSTS.has(host) || host.startsWith("169.254.")) {
    throw new Error("Blocked cloud instance metadata address in action target URL.");
  }
  return parsed;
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
    "IMPORTANT: These actions will NOT run automatically — a human operator will review, optionally edit, and click 'Approve & Execute'.",
    `Return at most ${config.actionQueue.maxActionsPerRun} proposed_actions matching the JSON schema.`,
    "",
    "Urgent Items:",
    ...candidates.map(
      (i) =>
        `- [${i.priority.toUpperCase()}] ${i.itemId} (${i.title}) — nextStep=${i.nextStep}`,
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

/**
 * Approves & executes (or dismisses) a staged action upon explicit human instruction,
 * persisting the decision durably to both SQLite and object storage.
 */
export async function decideAndExecuteStagedAction(opts: {
  dbPath: string;
  storage: StorageAdapter;
  actionId: string;
  decision: "approve" | "dismiss";
  actorEmail: string;
  overrideTarget?: string;
  overridePayload?: Record<string, unknown>;
}): Promise<StagedActionRecord> {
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
    return dismissed;
  }

  const effectiveTarget =
    opts.overrideTarget !== undefined ? opts.overrideTarget.trim() : resolveDefaultActionUrl(action);
  const effectivePayload = scrubJsonValue(opts.overridePayload ?? action.payload);

  if (!effectiveTarget) {
    throw new Error(
      `Action "${action.id}" (${action.kind}) requires a target URL (provide target URL or configure SLACK_WEBHOOK_URL / TEAMS_WEBHOOK_URL / OUTBOUND_WEBHOOK_URL).`,
    );
  }

  const safeUrl = assertSafeActionTargetUrl(effectiveTarget);
  let status: StagedActionRecord["status"] = "executed";
  let executionResult = "";

  try {
    let bodyObj: unknown = effectivePayload;
    let method = "POST";
    const headers: Record<string, string> = { "Content-Type": "application/json" };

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
          : `${action.title} — ${action.rationale}`;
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

    const resp = await fetch(safeUrl.toString(), {
      method,
      headers,
      body: method === "GET" || method === "HEAD" ? undefined : JSON.stringify(bodyObj),
      signal: AbortSignal.timeout(20_000),
    });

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
