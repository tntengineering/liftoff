import crypto from "node:crypto";
import fs from "node:fs";
import type { AgentConfig } from "../config.ts";
import { setAgentPausedState } from "../onboarding/fleet.ts";
import { scrubSecrets } from "../security/redact.ts";
import { recordTeamActivity } from "../server/multiplayer.ts";
import {
  AgentDatabase,
  type LearnedRuleRecord,
  type PipelineTriggerRequest,
  type StagedActionRecord,
} from "../storage/db.ts";
import { STORAGE_KEYS, type StorageAdapter } from "../storage/adapter.ts";
import { decideAndExecuteStagedAction } from "./action-queue.ts";
import { type ActionUndoRecord, undoExecutedAction } from "./action-undo-verify.ts";
import { isSafeLearnedRule } from "./memory.ts";
import { detectLearnedRuleConflicts, type RuleConflictFinding } from "./playbook-eval.ts";

export const FORWARDED_INTAKE_STATE_KEY = "forwarded_intake_queue_v1";

export interface ForwardedIntakeRecord {
  id: string;
  queuedAt: string;
  actor: string;
  channel: "slack" | "teams" | "email" | "chat";
  subject: string;
  bodyText: string;
}

export type ParsedReplyIntent =
  | {
      kind: "approve_action";
      actionId?: string;
      note?: string;
    }
  | {
      kind: "dismiss_action";
      actionId?: string;
      note?: string;
    }
  | {
      kind: "undo_action";
      actionId?: string;
      note?: string;
    }
  | {
      kind: "assign_item";
      itemId: string;
      owner: string;
      resolved: boolean;
      note: string;
    }
  | {
      kind: "learn_rule";
      ruleText: string;
    }
  | {
      kind: "run_now";
      focusQuery?: string;
      note?: string;
    }
  | {
      kind: "pause_schedule";
      note?: string;
    }
  | {
      kind: "resume_schedule";
      note?: string;
    }
  | {
      kind: "ask_status";
      focusQuery?: string;
    }
  | {
      kind: "forwarded_intake";
      subject: string;
      bodyText: string;
    }
  | {
      kind: "unknown";
      rawText: string;
    };

export interface ReplyExecutionOutcome {
  ok: boolean;
  intent: ParsedReplyIntent["kind"];
  channel: "slack" | "teams" | "email" | "chat";
  actor: string;
  replyMessage: string;
  actionRecord?: StagedActionRecord;
  undoRecord?: ActionUndoRecord;
  learnedRule?: LearnedRuleRecord;
  ruleConflicts?: RuleConflictFinding[];
  updatedItemId?: string;
  triggerRequest?: PipelineTriggerRequest;
  paused?: boolean;
  forwardedIntake?: ForwardedIntakeRecord;
}

/**
 * Extracts clean reply text and sender identity across Slack Events/Slash payloads,
 * Microsoft Teams outgoing webhooks, inbound email webhooks (Postmark/SendGrid/Mailgun),
 * or plain JSON `{ text, from }`.
 */
export function extractInboundReplyEnvelope(body: Record<string, unknown>): {
  channel: "slack" | "teams" | "email" | "chat";
  text: string;
  actor: string;
  slackChallenge?: string;
  subject?: string;
} {
  // Slack Events API url_verification handshake
  if (body.type === "url_verification" && typeof body.challenge === "string") {
    return {
      channel: "slack",
      text: "",
      actor: "slack-system",
      slackChallenge: body.challenge,
    };
  }

  // Slack Events API message event
  if (body.event && typeof body.event === "object") {
    const ev = body.event as Record<string, unknown>;
    const raw = String(ev.text ?? "").replace(/<@[A-Z0-9]+>/g, "").trim();
    const user = String(ev.user ?? body.user_name ?? "slack-operator");
    return { channel: "slack", text: raw, actor: user };
  }

  // Slack Slash Command (`command`, `text`, `user_name`)
  if (typeof body.command === "string" || typeof body.response_url === "string") {
    return {
      channel: "slack",
      text: String(body.text ?? "").trim(),
      actor: String(body.user_name ?? body.user_id ?? "slack-operator"),
    };
  }

  // Microsoft Teams Outgoing Webhook (`serviceUrl` or `channelId === "msteams"`)
  if (body.channelId === "msteams" || typeof body.serviceUrl === "string") {
    const raw = String(body.text ?? "")
      .replace(/<at>[\s\S]*?<\/at>/gi, "")
      .replace(/<[^>]+>/g, " ")
      .trim();
    const fromObj =
      body.from && typeof body.from === "object" ? (body.from as Record<string, unknown>) : {};
    return {
      channel: "teams",
      text: raw,
      actor: String(fromObj.name ?? fromObj.id ?? "teams-operator"),
    };
  }

  // Inbound Email JSON (Postmark `StrippedTextReply` / `TextBody`, SendGrid/Mailgun `stripped-text` / `subject`)
  const rawSubject =
    typeof body.Subject === "string"
      ? body.Subject.trim()
      : typeof body.subject === "string"
        ? body.subject.trim()
        : "";
  const isForwardedEmailSubject = /^(?:fwd|fw)\s*:/i.test(rawSubject);
  const hasEmailBodyField =
    typeof body.StrippedTextReply === "string" ||
    typeof body["stripped-text"] === "string" ||
    typeof body.TextBody === "string" ||
    typeof body["body-plain"] === "string";

  if (hasEmailBodyField || isForwardedEmailSubject) {
    const sender = String(body.From ?? body.from ?? body.sender ?? "email-operator");
    const fullEmailBody = String(
      body.TextBody ??
        body["body-plain"] ??
        body.StrippedTextReply ??
        body["stripped-text"] ??
        body.text ??
        body.message ??
        "",
    ).trim();

    if (isForwardedEmailSubject) {
      const combined = /^(?:fwd|fw|intake|analyze\s+this)\s*:/i.test(fullEmailBody)
        ? fullEmailBody
        : fullEmailBody
          ? `${rawSubject}\n${fullEmailBody}`
          : rawSubject;
      return {
        channel: "email",
        text: combined,
        actor: sender,
        subject: rawSubject,
      };
    }

    if (/^(?:fwd|fw|intake|analyze\s+this)\s*:/i.test(fullEmailBody)) {
      return {
        channel: "email",
        text: fullEmailBody,
        actor: sender,
        ...(rawSubject ? { subject: rawSubject } : {}),
      };
    }

    const firstLine =
      String(
        body.StrippedTextReply ?? body["stripped-text"] ?? body.TextBody ?? body["body-plain"] ?? "",
      )
        .split(/\r?\n/)
        .map((ln) => ln.trim())
        .find((ln) => ln.length > 0 && !ln.startsWith(">")) ?? "";
    return {
      channel: "email",
      text: firstLine,
      actor: sender,
      ...(rawSubject ? { subject: rawSubject } : {}),
    };
  }

  return {
    channel: "chat",
    text: String(body.text ?? body.message ?? body.reply ?? "").trim(),
    actor: String(body.actor ?? body.from ?? body.authorEmail ?? "operator@local"),
  };
}

function extractRunFocusQuery(rawCandidate: string | undefined): string | undefined {
  if (!rawCandidate) return undefined;
  const stripped = rawCandidate
    .trim()
    .replace(/[.!?]+$/g, "")
    .replace(/\s+(?:right\s+now|now|immediately|asap|today|please)$/i, "")
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim();
  if (!stripped) return undefined;
  if (
    /^(?:a\s+|an\s+|the\s+)?(?:fresh\s+|new\s+|quick\s+|full\s+|manual\s+|immediate\s+)?(?:run|check|scan|pass|sweep|evaluation|agent|everything|all|it|again|now|right\s+now)$/i.test(
      stripped,
    )
  ) {
    return undefined;
  }
  return stripped;
}

/**
 * Parses natural-language reply commands so users can approve/dismiss staged actions,
 * claim/assign items, teach playbook rules, trigger/pause runs, check status, or forward intake.
 */
export function parseNaturalReplyIntent(rawInput: string): ParsedReplyIntent {
  const normalizedRaw = rawInput.replace(/\r\n/g, "\n").trim();
  if (!normalizedRaw) {
    return { kind: "unknown", rawText: "" };
  }

  // Forwarded email/note intake ("Fwd: ...", "FW: ...", "Intake: ...", "Analyze this: ...")
  const intakeMatch = normalizedRaw.match(
    /^(?:fwd|fw|intake|analyze\s+this)\s*:\s*([\s\S]*)$/i,
  );
  if (intakeMatch) {
    const remainder = (intakeMatch[1] ?? "").trim();
    if (!remainder) {
      return { kind: "forwarded_intake", subject: "Forwarded intake", bodyText: "" };
    }
    const newlineIdx = remainder.indexOf("\n");
    if (newlineIdx >= 0) {
      const firstLine = remainder.slice(0, newlineIdx).replace(/\s+/g, " ").trim();
      const restLines = remainder.slice(newlineIdx + 1).trim();
      const fallbackLine = restLines.split("\n")[0]?.trim() ?? "";
      const subject = (firstLine || fallbackLine || "Forwarded intake").slice(0, 160);
      const bodyText = restLines || firstLine;
      return { kind: "forwarded_intake", subject, bodyText };
    }
    const singleLine = remainder.replace(/\s+/g, " ").trim();
    const sentenceEnd = singleLine.search(/[.!?](?:\s|$)/);
    const subject = (
      sentenceEnd > 0 && sentenceEnd <= 100
        ? singleLine.slice(0, sentenceEnd)
        : singleLine.slice(0, 100)
    ).trim();
    return {
      kind: "forwarded_intake",
      subject: subject || "Forwarded intake",
      bodyText: singleLine,
    };
  }

  const cleaned = normalizedRaw.replace(/\s+/g, " ");

  // Explicit rule teaching: "Learn: ...", "Rule: ...", "Always ...", "Stop flagging ...", "From now on ..."
  const explicitRule = cleaned.match(
    /^(?:learn|rule|playbook|teach)\s*[:\-]\s*(.+)$/i,
  );
  if (explicitRule?.[1]) {
    return { kind: "learn_rule", ruleText: explicitRule[1].trim() };
  }
  if (/^(?:always\s+|never\s+|stop\s+flagging\s+|ignore\s+all\s+|from\s+now\s+on\b)/i.test(cleaned)) {
    return { kind: "learn_rule", ruleText: cleaned };
  }

  // Item owner assignment or resolution ("Assign sig-101 to @maya", "Claim sig-101", "Resolve sig-101")
  const assignMatch = cleaned.match(
    /^(?:assign|route)\s+([A-Za-z0-9_.:-]+)\s+to\s+(@?[A-Za-z0-9_.-]+)(?:\s*[:\-]\s*(.*))?$/i,
  );
  if (assignMatch?.[1] && assignMatch[2]) {
    const owner = assignMatch[2].startsWith("@") ? assignMatch[2] : `@${assignMatch[2]}`;
    return {
      kind: "assign_item",
      itemId: assignMatch[1],
      owner,
      resolved: false,
      note: (assignMatch[3] ?? `Assigned to ${owner} via reply`).trim(),
    };
  }

  const claimMatch = cleaned.match(
    /^claim\s+([A-Za-z0-9_.:-]+)(?:\s+(?:for|by)\s+(@?[A-Za-z0-9_.-]+))?(?:\s*[:\-]\s*(.*))?$/i,
  );
  if (claimMatch?.[1]) {
    const ownerRaw = claimMatch[2]?.trim() ?? "";
    const owner = ownerRaw ? (ownerRaw.startsWith("@") ? ownerRaw : `@${ownerRaw}`) : "";
    return {
      kind: "assign_item",
      itemId: claimMatch[1],
      owner,
      resolved: false,
      note: (claimMatch[3] ?? "Claimed via reply").trim(),
    };
  }

  const resolveMatch = cleaned.match(
    /^(?:resolve|close|mark)\s+([A-Za-z0-9_.:-]+)(?:\s+(?:resolved|done|handled|closed))?(?:\s*[:\-]\s*(.*))?$/i,
  );
  if (resolveMatch?.[1]) {
    return {
      kind: "assign_item",
      itemId: resolveMatch[1],
      owner: "",
      resolved: true,
      note: (resolveMatch[2] ?? "Marked resolved via reply").trim(),
    };
  }

  // Approve, dismiss, or undo staged action ("Approve act-123", "LGTM", "Dismiss act-123", "Undo act-123")
  const actionIdMatch = cleaned.match(/\b(act-[A-Za-z0-9_-]+)\b/i);
  const extractedActId = actionIdMatch?.[1];

  if (/^(?:undo|revert|rollback|roll\s+back)\b/i.test(cleaned)) {
    const explicitUndoToken = cleaned.match(
      /^(?:undo|revert|rollback|roll\s+back)\s+([A-Za-z0-9_.:-]+)(?:\s*[:\-]\s*(.*))?$/i,
    )?.[1];
    const isFillerWord =
      explicitUndoToken !== undefined &&
      /^(?:it|last|that|latest|action|previous|now|please)$/i.test(explicitUndoToken);
    const resolvedActionId = extractedActId ?? (!isFillerWord ? explicitUndoToken : undefined);
    return {
      kind: "undo_action",
      ...(resolvedActionId ? { actionId: resolvedActionId } : {}),
      note: cleaned,
    };
  }

  if (/^(?:approve|approved|yes|lgtm|ship\s+it|confirm|execute|send\s+it)\b/i.test(cleaned)) {
    return {
      kind: "approve_action",
      actionId: extractedActId,
      note: cleaned,
    };
  }

  if (/^(?:reject|dismiss|skip|cancel|ignore|drop)\b/i.test(cleaned)) {
    return {
      kind: "dismiss_action",
      actionId: extractedActId,
      note: cleaned,
    };
  }

  // Schedule pause / resume ("Pause runs on Monday for the holiday", "Snooze runs until tomorrow", "Resume runs", "Unpause agent")
  if (
    /^(?:please\s+)?(?:resume|unpause|unsnooze|reactivate)\b/i.test(cleaned) ||
    /^(?:please\s+)?turn\s+(?:scheduled\s+runs|the\s+schedule|schedule|agent)\s+back\s+on\b/i.test(
      cleaned,
    )
  ) {
    return {
      kind: "resume_schedule",
      note: cleaned,
    };
  }

  if (
    /^(?:please\s+)?(?:pause|snooze|suspend|freeze)\b/i.test(cleaned) ||
    /^(?:please\s+)?(?:hold|stop)\s+(?:the\s+)?(?:scheduled\s+)?(?:runs|schedule|agent)\b/i.test(
      cleaned,
    )
  ) {
    return {
      kind: "pause_schedule",
      note: cleaned,
    };
  }

  // Status briefing queries ("What's urgent today?", "What needs attention?", "Status check", "How many actions are waiting?")
  if (
    /^(?:status(?:\s+check|\s+update|\s+report)?|agent\s+status|briefing|daily\s+briefing)[?.!]*$/i.test(
      cleaned,
    ) ||
    /^(?:what(?:['\u2019]s|\s+is|\s+are)?|anything|which\s+items?)\b.*\b(?:urgent|attention|waiting|pending|critical|status|happening|on\s+deck|queue|queued|action\s+required)\b/i.test(
      cleaned,
    ) ||
    /^how\s+many\b.*\b(?:actions?|items?|alerts?|approvals?|signals?|urgent|waiting|pending)\b/i.test(
      cleaned,
    ) ||
    /^(?:show|list|check)\s+(?:the\s+)?(?:current\s+)?(?:status|urgent\s+items?|pending\s+actions?)[?.!]*$/i.test(
      cleaned,
    )
  ) {
    return { kind: "ask_status" };
  }

  // Immediate run triggers ("Run a fresh check right now", "Run now", "Trigger a run on Acme", "Check retention desk now")
  const runVerbMatch = cleaned.match(
    /^(?:please\s+)?(?:run|re-?run|trigger|start|kick\s+off)(?:\s+(?:a|an|the))?(?:\s+(?:fresh|new|immediate|quick|manual|full))?(?:\s+agent)?(?:\s+(?:run|check|scan|pass|sweep|evaluation))?(?:\s+(?:on|for|about|targeting)\s+(.+?))?(?:\s+(?:right\s+now|now|immediately|asap|please))?[.!]*$/i,
  );
  if (
    runVerbMatch &&
    (/\b(?:run|re-?run|check|scan|pass|sweep|evaluation|now|immediately|asap)\b/i.test(cleaned))
  ) {
    const focusQuery = extractRunFocusQuery(runVerbMatch[1]);
    return {
      kind: "run_now",
      ...(focusQuery ? { focusQuery } : {}),
      note: cleaned,
    };
  }

  const checkNowMatch = cleaned.match(
    /^(?:please\s+)?(?:check|scan|run)\s+(.+?)\s+(?:right\s+now|now|immediately|asap)(?:\s+please)?[.!]*$/i,
  );
  if (checkNowMatch) {
    const focusQuery = extractRunFocusQuery(checkNowMatch[1]);
    return {
      kind: "run_now",
      ...(focusQuery ? { focusQuery } : {}),
      note: cleaned,
    };
  }

  return { kind: "unknown", rawText: cleaned };
}

/**
 * Executes a parsed plain-English reply against SQLite & object storage:
 * - Approves & dispatches (or dismisses) staged actions in `/actions`
 * - Assigns `@owners` or marks items resolved in `/team`
 * - Saves validated Playbook rules into `learned_rules`
 */
export async function executeInboundReply(opts: {
  config: AgentConfig;
  dbPath: string;
  storage: StorageAdapter;
  replyText: string;
  actor: string;
  channel?: "slack" | "teams" | "email" | "chat";
  overrideActionTarget?: string;
}): Promise<ReplyExecutionOutcome> {
  const channel = opts.channel ?? "chat";
  const actor = scrubSecrets(opts.actor.trim() || "operator");
  const intent = parseNaturalReplyIntent(opts.replyText);

  if (intent.kind === "unknown") {
    return {
      ok: false,
      intent: "unknown",
      channel,
      actor,
      replyMessage:
        "Reply with 'Approve [act-id]', 'Dismiss [act-id]', 'Undo [act-id]', 'Assign <item-id> to @name', 'Resolve <item-id>', 'Learn: <new rule>', 'Run now', 'Pause runs', 'Status check', or 'Fwd: <note>'.",
    };
  }

  if (intent.kind === "run_now") {
    const nowIso = new Date().toISOString();
    const cleanFocus = intent.focusQuery ? scrubSecrets(intent.focusQuery) : undefined;
    const trig: PipelineTriggerRequest = {
      requestId: `reply-trig-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
      requestedAt: nowIso,
      requestedBy: `${channel}:${actor}`,
      reason: cleanFocus ? `Focus: ${cleanFocus}` : `Requested via ${channel} reply`,
      handled: false,
    };

    const db = new AgentDatabase(opts.dbPath);
    try {
      db.setState("pipeline_trigger_latest", trig);
      if (cleanFocus) {
        db.setState("next_run_focus_query", cleanFocus);
      }
    } finally {
      db.close();
    }

    await opts.storage.putObject(STORAGE_KEYS.pipelineTrigger, JSON.stringify(trig, null, 2), {
      contentType: "application/json",
    });

    await recordTeamActivity(opts.storage, opts.config, {
      actorEmail: actor,
      kind: "run_triggered",
      summary: cleanFocus
        ? `Triggered immediate run focused on "${cleanFocus}" via ${channel} reply`
        : `Triggered immediate run via ${channel} reply`,
      targetId: trig.requestId,
    });

    return {
      ok: true,
      intent: "run_now",
      channel,
      actor,
      triggerRequest: trig,
      replyMessage: cleanFocus
        ? `Queued a fresh run focused on "${cleanFocus}" (${trig.requestId}). Results will post as soon as the check finishes.`
        : `Queued a fresh run right now (${trig.requestId}). Results will post as soon as the check finishes.`,
    };
  }

  if (intent.kind === "pause_schedule" || intent.kind === "resume_schedule") {
    const paused = intent.kind === "pause_schedule";
    fs.mkdirSync(opts.config.repoDir, { recursive: true });
    const pauseRes = setAgentPausedState(opts.config.repoDir, paused, {
      cwd: opts.config.repoDir,
      applyCloud: false,
    });

    await recordTeamActivity(opts.storage, opts.config, {
      actorEmail: actor,
      kind: "override",
      summary: `${paused ? "Paused" : "Resumed"} scheduled runs for ${pauseRes.slug} via ${channel} reply`,
      targetId: pauseRes.slug,
    });

    return {
      ok: true,
      intent: intent.kind,
      channel,
      actor,
      paused: pauseRes.paused,
      replyMessage: paused
        ? `Paused scheduled runs for ${pauseRes.slug}. Reply 'Resume runs' whenever you want scheduled checks back on.`
        : `Resumed scheduled runs for ${pauseRes.slug}.`,
    };
  }

  if (intent.kind === "ask_status") {
    const db = new AgentDatabase(opts.dbPath);
    let latestRun: ReturnType<AgentDatabase["getRun"]>;
    let urgentItems: ReturnType<AgentDatabase["queryItems"]> = [];
    let pendingActions: StagedActionRecord[] = [];
    try {
      latestRun = db.getRun();
      if (latestRun) {
        urgentItems = db.queryItems({ runId: latestRun.runId, actionOnly: true });
      }
      pendingActions = db.listStagedActions({ status: "pending" });
    } finally {
      db.close();
    }

    if (!latestRun) {
      const pendingNote =
        pendingActions.length > 0
          ? `${pendingActions.length} staged action(s) waiting for approval (${pendingActions
              .slice(0, 3)
              .map((a) => `${a.id}: ${a.title}`)
              .join("; ")}).`
          : "0 staged actions waiting for approval.";
      return {
        ok: true,
        intent: "ask_status",
        channel,
        actor,
        replyMessage: `Status briefing for ${opts.config.name}: no runs recorded yet. ${pendingNote}`,
      };
    }

    const topUrgent = urgentItems
      .slice(0, 3)
      .map((it) => `[${it.priority.toUpperCase()}] ${it.title} (${it.itemId})`)
      .join("; ");
    const urgentSentence =
      urgentItems.length > 0
        ? `${urgentItems.length} of ${latestRun.itemsTotal} item(s) need attention: ${topUrgent}.`
        : `0 urgent items across ${latestRun.itemsTotal} checked item(s).`;
    const actionsSentence =
      pendingActions.length > 0
        ? `${pendingActions.length} staged action(s) waiting for approval (${pendingActions
            .slice(0, 3)
            .map((a) => `${a.id}: ${a.title}`)
            .join("; ")}).`
        : "0 staged actions waiting for approval.";

    return {
      ok: true,
      intent: "ask_status",
      channel,
      actor,
      replyMessage: `Status briefing for ${opts.config.name} (latest run ${latestRun.runId}, ${latestRun.status}): ${urgentSentence} ${actionsSentence}`,
    };
  }

  if (intent.kind === "forwarded_intake") {
    const nowIso = new Date().toISOString();
    const cleanSubject = scrubSecrets(intent.subject.trim() || "Forwarded intake").slice(0, 200);
    const cleanBody = scrubSecrets(intent.bodyText.trim()).slice(0, 16_000);
    const intakeRecord: ForwardedIntakeRecord = {
      id: `intake-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
      queuedAt: nowIso,
      actor,
      channel,
      subject: cleanSubject,
      bodyText: cleanBody,
    };

    const trig: PipelineTriggerRequest = {
      requestId: `intake-trig-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
      requestedAt: nowIso,
      requestedBy: `${channel}:${actor}`,
      reason: `Forwarded intake: ${cleanSubject.slice(0, 100)}`,
      handled: false,
    };

    const db = new AgentDatabase(opts.dbPath);
    try {
      const existing = db.getState<ForwardedIntakeRecord[]>(FORWARDED_INTAKE_STATE_KEY) ?? [];
      const list = Array.isArray(existing) ? existing : [];
      db.setState(FORWARDED_INTAKE_STATE_KEY, [...list, intakeRecord].slice(-100));
      db.setState("pipeline_trigger_latest", trig);
    } finally {
      db.close();
    }

    await opts.storage.putObject(STORAGE_KEYS.pipelineTrigger, JSON.stringify(trig, null, 2), {
      contentType: "application/json",
    });

    await recordTeamActivity(opts.storage, opts.config, {
      actorEmail: actor,
      kind: "run_triggered",
      summary: `Queued forwarded intake (${intakeRecord.id}): "${cleanSubject.slice(0, 80)}"`,
      targetId: intakeRecord.id,
    });

    return {
      ok: true,
      intent: "forwarded_intake",
      channel,
      actor,
      forwardedIntake: intakeRecord,
      triggerRequest: trig,
      replyMessage: `Queued forwarded intake "${cleanSubject}" (${intakeRecord.id}) and triggered an evaluation run (${trig.requestId}).`,
    };
  }

  if (intent.kind === "undo_action") {
    const undoRes = await undoExecutedAction({
      dbPath: opts.dbPath,
      repoDir: opts.config.repoDir,
      actionId: intent.actionId,
      actor,
    });

    let updatedStaged: StagedActionRecord | undefined;
    if (undoRes.record?.actionId) {
      const db = new AgentDatabase(opts.dbPath);
      try {
        updatedStaged = db.getStagedAction(undoRes.record.actionId);
      } finally {
        db.close();
      }
      if (undoRes.ok && updatedStaged && opts.storage.kind !== "none") {
        await opts.storage.putObject(
          `${STORAGE_KEYS.actionDecisionsPrefix}/${updatedStaged.id}.json`,
          JSON.stringify(updatedStaged, null, 2),
          { contentType: "application/json" },
        );
      }
    }

    if (undoRes.ok) {
      await recordTeamActivity(opts.storage, opts.config, {
        actorEmail: actor,
        kind: "override",
        summary: `Undid action ${undoRes.record?.actionId ?? intent.actionId ?? "latest"} via ${channel} reply`,
        targetId: undoRes.record?.actionId ?? intent.actionId,
      });
    }

    return {
      ok: undoRes.ok,
      intent: "undo_action",
      channel,
      actor,
      ...(updatedStaged ? { actionRecord: updatedStaged } : {}),
      ...(undoRes.record ? { undoRecord: undoRes.record } : {}),
      replyMessage: undoRes.message,
    };
  }

  if (intent.kind === "approve_action" || intent.kind === "dismiss_action") {
    let targetActionId = intent.actionId;
    if (!targetActionId) {
      const db = new AgentDatabase(opts.dbPath);
      try {
        const pending = db.listStagedActions({ status: "pending", limit: 5 });
        if (pending.length === 0) {
          return {
            ok: false,
            intent: intent.kind,
            channel,
            actor,
            replyMessage: "No pending staged actions are waiting for approval right now.",
          };
        }
        targetActionId = pending[0]!.id;
      } finally {
        db.close();
      }
    }

    const decision = intent.kind === "approve_action" ? "approve" : "dismiss";
    const record = await decideAndExecuteStagedAction({
      dbPath: opts.dbPath,
      trustMode: opts.config.trustMode,
      repoDir: opts.config.repoDir,
      storage: opts.storage,
      actionId: targetActionId,
      decision,
      actorEmail: actor,
      overrideTarget: opts.overrideActionTarget,
    });

    await recordTeamActivity(opts.storage, opts.config, {
      actorEmail: actor,
      kind: "override",
      summary: `${decision === "approve" ? "Approved" : "Dismissed"} action ${record.id} via ${channel} reply`,
      targetId: record.id,
    });

    return {
      ok: record.status !== "failed",
      intent: intent.kind,
      channel,
      actor,
      actionRecord: record,
      replyMessage:
        decision === "approve"
          ? `Approved and executed ${record.id} (${record.title}): ${record.executionResult ?? "sent"}.`
          : `Dismissed staged action ${record.id} (${record.title}).`,
    };
  }

  if (intent.kind === "assign_item") {
    const nowIso = new Date().toISOString();
    const resolvedOwner =
      intent.owner || (actor.startsWith("@") ? actor : `@${actor.split("@")[0] || "operator"}`);
    const annId = `ann-reply-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
    const payload: Record<string, unknown> = {
      owner: resolvedOwner,
      ...(intent.resolved ? { status: "resolved", actionRequired: false } : {}),
    };

    const db = new AgentDatabase(opts.dbPath);
    try {
      db.upsertAnnotation({
        id: annId,
        createdAt: nowIso,
        authorEmail: actor,
        targetKind: "item",
        targetId: intent.itemId,
        formKind: "item_override",
        note: intent.note,
        payload,
      });
    } finally {
      db.close();
    }

    if (opts.storage.kind !== "none") {
      await opts.storage.putObject(
        `${STORAGE_KEYS.annotationsPrefix}/${annId}.json`,
        JSON.stringify(
          {
            id: annId,
            createdAt: nowIso,
            authorEmail: actor,
            targetKind: "item",
            targetId: intent.itemId,
            formKind: "item_override",
            note: intent.note,
            payload,
          },
          null,
          2,
        ),
        { contentType: "application/json" },
      );
    }

    await recordTeamActivity(opts.storage, opts.config, {
      actorEmail: actor,
      kind: "assignment",
      summary: intent.resolved
        ? `Resolved ${intent.itemId} via ${channel} reply`
        : `Assigned ${intent.itemId} to ${resolvedOwner} via ${channel} reply`,
      targetId: intent.itemId,
    });

    return {
      ok: true,
      intent: "assign_item",
      channel,
      actor,
      updatedItemId: intent.itemId,
      replyMessage: intent.resolved
        ? `Marked ${intent.itemId} resolved (${intent.note}).`
        : `Assigned ${intent.itemId} to ${resolvedOwner} and saved to team memory.`,
    };
  }

  // intent.kind === "learn_rule"
  if (!isSafeLearnedRule(intent.ruleText)) {
    return {
      ok: false,
      intent: "learn_rule",
      channel,
      actor,
      replyMessage:
        "That rule was rejected by LiftOff's safety filter (rules must be 8 to 500 characters, contain no secrets, and never weaken security gates).",
    };
  }

  const nowIso = new Date().toISOString();
  const ruleId = `rule-reply-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
  const status: LearnedRuleRecord["status"] =
    opts.config.memory.selfImproveMode === "propose" ? "proposed" : "active";

  const learned: LearnedRuleRecord = {
    id: ruleId,
    createdAt: nowIso,
    updatedAt: nowIso,
    status,
    source: "operator",
    ruleText: scrubSecrets(intent.ruleText),
    rationale: `Taught via ${channel} reply by ${actor}`,
    approvedBy: status === "active" ? actor : undefined,
  };

  const db = new AgentDatabase(opts.dbPath);
  let conflicts: RuleConflictFinding[] = [];
  try {
    const activeRules = db.listLearnedRules("active", 200);
    conflicts = detectLearnedRuleConflicts(learned.ruleText, activeRules);
    db.upsertLearnedRule(learned);
  } finally {
    db.close();
  }

  if (opts.storage.kind !== "none") {
    await opts.storage.putObject(
      `${STORAGE_KEYS.learnedRulesPrefix}/${ruleId}.json`,
      JSON.stringify(learned, null, 2),
      { contentType: "application/json" },
    );
  }

  await recordTeamActivity(opts.storage, opts.config, {
    actorEmail: actor,
    kind: "rule_approved",
    summary: `${status === "active" ? "Activated" : "Proposed"} rule via ${channel} reply: "${learned.ruleText.slice(0, 80)}"`,
    targetId: ruleId,
  });

  const conflictWarningNote =
    conflicts.length > 0
      ? ` Conflict warning: overlaps/conflicts with ${conflicts
          .map(
            (c) =>
              `rule ${c.existingRuleId} ("${c.existingRuleText}", ${c.kind}: ${c.explanation})`,
          )
          .join("; ")}.`
      : "";

  const baseReplyMessage =
    status === "active"
      ? `Saved active Playbook rule (${ruleId}): "${learned.ruleText}". Tomorrow's run will follow it automatically.`
      : `Queued Playbook rule (${ruleId}) for 1-click approval in /memory: "${learned.ruleText}".`;

  return {
    ok: true,
    intent: "learn_rule",
    channel,
    actor,
    learnedRule: learned,
    ...(conflicts.length > 0 ? { ruleConflicts: conflicts } : {}),
    replyMessage: `${baseReplyMessage}${conflictWarningNote}`,
  };
}
