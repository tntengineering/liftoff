import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { scrubJsonValue, scrubSecrets } from "./redact.ts";
import { AgentDatabase, type StagedActionKind, type StagedActionRecord } from "../storage/db.ts";

/**
 * Wave 2A: External Client Outbox Quarantine (`src/security/outbox-quarantine.ts`)
 *
 * Intercepts outbound client communications across Gmail, Outlook, Slack / Slack Connect,
 * Microsoft Teams, HubSpot email/sequences, and generic outbound email/messaging tools:
 * - Classifies every recipient against organization internal domains (`ORG_INTERNAL_DOMAINS`
 *   with automatic fallback to `UI_ADMIN_EMAILS`).
 * - Detects Slack Connect / shared external channels (`is_ext_shared`, `is_shared`, `#ext-*`,
 *   `client-*`, `external_org`).
 * - Scans outbound copy for confidential agency/margin/churn terms before anything leaves.
 * - Rewrites outbound payloads to Draft mode and stages a `pending` `StagedActionRecord`
 *   with `EXTERNAL CLIENT` / `CONFIDENTIAL TERM` badges and impact receipts in `/actions`.
 */

export interface OutboxQuarantinePolicy {
  internalDomains: string[];
  confidentialTerms: string[];
  quarantineExternalRecipients: boolean;
}

export type OutboxChannelKind = "email" | "slack" | "teams" | "crm-email" | "none";

export type OutboxBadgeLabel = "EXTERNAL CLIENT" | "CONFIDENTIAL TERM" | "INTERNAL TEAM";

export interface OutboxInspectionResult {
  isOutboundCommunication: boolean;
  channelKind: OutboxChannelKind;
  allRecipients: string[];
  internalRecipients: string[];
  externalRecipients: string[];
  isExternalSlackConnect: boolean;
  requiresQuarantine: boolean;
  confidentialHits: string[];
  draftOnlyPayload: Record<string, unknown>;
  badgeLabel: OutboxBadgeLabel;
  reason: string;
}

export const DEFAULT_OUTBOX_CONFIDENTIAL_TERMS: readonly string[] = [
  "gross margin",
  "net margin",
  "churn risk",
  "internal only",
  "do not share",
  "cost basis",
  "agency markup",
  "termination",
];

const RECIPIENT_FIELD_KEYS = [
  "to",
  "cc",
  "bcc",
  "recipient",
  "recipients",
  "email",
  "emails",
  "attendees",
  "toRecipients",
  "ccRecipients",
  "bccRecipients",
  "hs_email_to_email",
  "hs_email_cc_email",
  "hs_email_bcc_email",
] as const;

const CONTENT_TEXT_KEYS = [
  "subject",
  "title",
  "body",
  "body_html",
  "bodyHtml",
  "html",
  "text",
  "content",
  "markdown",
  "snippet",
  "notes",
  "description",
  "hs_email_subject",
  "hs_email_text",
  "hs_email_html",
] as const;

const READ_ONLY_OUTBOX_TOOL_REGEX =
  /(?:^|[\s_.:-])(?:get|batchget|read|list|search|fetch|find|describe|inspect|history|poll|sync_inbound)(?:$|[\s_.:-])/i;

const OUTBOUND_SEND_VERB_REGEX =
  /(?:^|[\s_.:-])(?:send|post|reply|forward|compose|draft|create_draft|enroll|invite|broadcast|dispatch|publish|message|email|mail)(?:$|[\s_.:-])/i;

const EMAIL_CONNECTOR_OR_TOOL_REGEX =
  /(?:^|[\s_./:-])(?:gmail|outlook|office365|o365|graph[-_]?mail|sendgrid|postmark|resend|mailgun|ses|smtp|imap|email|mail)(?:$|[\s_./:-])/i;

const CRM_CONNECTOR_REGEX =
  /(?:^|[\s_./:-])(?:hubspot|salesforce|outreach|salesloft|apollo|pipedrive|klaviyo|customerio|marketo|pardot|crm)(?:$|[\s_./:-])/i;

const CRM_OUTBOUND_TOOL_REGEX =
  /(?:email|mail|sequence|enroll|message|send|reply|forward|outreach|broadcast)/i;

const SLACK_CONNECTOR_OR_TOOL_REGEX =
  /(?:^|[\s_./:-])(?:slack|chat\.postmessage|post_slack|slack_post)(?:$|[\s_./:-])/i;

const TEAMS_CONNECTOR_OR_TOOL_REGEX =
  /(?:^|[\s_./:-])(?:teams|msteams|microsoft[-_]?teams|chatmessage)(?:$|[\s_./:-])/i;

function parseEnvFileSafe(envPath: string): Record<string, string> {
  if (!fs.existsSync(envPath)) {
    return {};
  }
  let raw = "";
  try {
    raw = fs.readFileSync(envPath, "utf8");
  } catch {
    return {};
  }
  const parsed: Record<string, string> = {};
  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const normalized = trimmed.startsWith("export ") ? trimmed.slice(7).trim() : trimmed;
    const eqIdx = normalized.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = normalized.slice(0, eqIdx).trim();
    let val = normalized.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    parsed[key] = val;
  }
  return parsed;
}

function extractEmailAddressesFromRawString(raw: string): string[] {
  const results: string[] = [];
  const chunks = raw.split(/[,;\r\n]+/);
  for (const chunk of chunks) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;

    const angleMatch = /<([^<>@\s]+@[^<>@\s]+)>/.exec(trimmed);
    if (angleMatch && angleMatch[1]) {
      const candidate = angleMatch[1].trim().toLowerCase();
      if (isPlausibleEmail(candidate)) {
        results.push(candidate);
      }
      continue;
    }

    const inlineMatches = trimmed.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g);
    if (inlineMatches) {
      for (const m of inlineMatches) {
        const candidate = m.trim().toLowerCase();
        if (isPlausibleEmail(candidate)) {
          results.push(candidate);
        }
      }
    }
  }
  return results;
}

function isPlausibleEmail(candidate: string): boolean {
  const atIdx = candidate.lastIndexOf("@");
  if (atIdx <= 0 || atIdx >= candidate.length - 3) return false;
  const domain = candidate.slice(atIdx + 1);
  return domain.includes(".") && !domain.startsWith(".") && !domain.endsWith(".");
}

function extractDomainFromEmail(email: string): string {
  const atIdx = email.lastIndexOf("@");
  if (atIdx < 0) return "";
  return email.slice(atIdx + 1).trim().toLowerCase();
}

function normalizeDomainToken(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/^@+/, "");
  if (!cleaned || cleaned.includes("@") || !cleaned.includes(".")) {
    return "";
  }
  return cleaned;
}

/**
 * Resolves the organization's Outbox Quarantine Policy from `ORG_INTERNAL_DOMAINS`
 * (falling back to domains extracted from `UI_ADMIN_EMAILS` in `agent.config.env` or `envOverrides`)
 * and merges `OUTBOX_CONFIDENTIAL_TERMS` onto the built-in agency/margin confidential terms.
 */
export function resolveOutboxQuarantinePolicy(
  repoDir: string,
  envOverrides?: Record<string, string | undefined>,
): OutboxQuarantinePolicy {
  const fileEnv = repoDir ? parseEnvFileSafe(path.join(repoDir, "agent.config.env")) : {};

  const readSetting = (key: string): string | undefined => {
    if (envOverrides && Object.prototype.hasOwnProperty.call(envOverrides, key)) {
      const overrideVal = envOverrides[key];
      if (overrideVal !== undefined) {
        return overrideVal;
      }
    }
    const fromFile = fileEnv[key];
    if (fromFile !== undefined && fromFile.trim() !== "") {
      return fromFile;
    }
    return process.env[key];
  };

  const domainSet = new Set<string>();
  const rawInternalDomains = readSetting("ORG_INTERNAL_DOMAINS") ?? "";
  for (const token of rawInternalDomains.split(/[,;\s]+/)) {
    const emailAddresses = extractEmailAddressesFromRawString(token);
    if (emailAddresses.length > 0) {
      for (const addr of emailAddresses) {
        const dom = extractDomainFromEmail(addr);
        if (dom) domainSet.add(dom);
      }
    } else {
      const dom = normalizeDomainToken(token);
      if (dom) domainSet.add(dom);
    }
  }

  if (domainSet.size === 0) {
    const adminEmailsRaw = readSetting("UI_ADMIN_EMAILS") ?? "";
    for (const addr of extractEmailAddressesFromRawString(adminEmailsRaw)) {
      const dom = extractDomainFromEmail(addr);
      if (dom) {
        domainSet.add(dom);
      }
    }
  }

  const termSet = new Set<string>(DEFAULT_OUTBOX_CONFIDENTIAL_TERMS.map((t) => t.toLowerCase()));
  const customTermsRaw = readSetting("OUTBOX_CONFIDENTIAL_TERMS") ?? "";
  for (const part of customTermsRaw.split(/[,;\r\n]+/)) {
    const normalized = part.trim().toLowerCase();
    if (normalized) {
      termSet.add(normalized);
    }
  }

  const rawQuarantineFlag = (
    readSetting("OUTBOX_QUARANTINE_EXTERNAL") ??
    readSetting("QUARANTINE_EXTERNAL_RECIPIENTS") ??
    "true"
  )
    .trim()
    .toLowerCase();
  const quarantineExternalRecipients = !["false", "0", "no", "off"].includes(rawQuarantineFlag);

  return {
    internalDomains: Array.from(domainSet),
    confidentialTerms: Array.from(termSet),
    quarantineExternalRecipients,
  };
}

function collectRecipientsFromValue(val: unknown, sink: Set<string>): void {
  if (typeof val === "string") {
    for (const addr of extractEmailAddressesFromRawString(val)) {
      sink.add(addr);
    }
    return;
  }
  if (Array.isArray(val)) {
    for (const item of val) {
      collectRecipientsFromValue(item, sink);
    }
    return;
  }
  if (val && typeof val === "object") {
    const obj = val as Record<string, unknown>;
    for (const nestedKey of ["email", "address", "value", "recipient", "emailAddress"] as const) {
      if (nestedKey in obj) {
        collectRecipientsFromValue(obj[nestedKey], sink);
      }
    }
  }
}

function extractAllRecipientsFromPayload(payload: Record<string, unknown>): string[] {
  const sink = new Set<string>();

  const scanContainer = (container: Record<string, unknown>): void => {
    for (const key of RECIPIENT_FIELD_KEYS) {
      if (key in container) {
        collectRecipientsFromValue(container[key], sink);
      }
    }
  };

  scanContainer(payload);
  if (payload.message && typeof payload.message === "object" && !Array.isArray(payload.message)) {
    scanContainer(payload.message as Record<string, unknown>);
  }
  if (
    payload.properties &&
    typeof payload.properties === "object" &&
    !Array.isArray(payload.properties)
  ) {
    scanContainer(payload.properties as Record<string, unknown>);
  }

  return Array.from(sink);
}

function isTruthyExternalOrg(val: unknown): boolean {
  if (val === true) return true;
  if (typeof val === "string") return val.trim().length > 0;
  if (Array.isArray(val)) return val.length > 0;
  if (val && typeof val === "object") return Object.keys(val as Record<string, unknown>).length > 0;
  return false;
}

function detectExternalSlackConnect(payload: Record<string, unknown>): boolean {
  const checkObj = (obj: Record<string, unknown>): boolean => {
    if (obj.is_ext_shared === true || obj.is_shared === true) {
      return true;
    }
    if (isTruthyExternalOrg(obj.external_org)) {
      return true;
    }
    for (const chKey of ["channel", "channel_name", "channelName", "target", "room"] as const) {
      const rawCh = obj[chKey];
      if (typeof rawCh === "string") {
        const lower = rawCh.trim().toLowerCase();
        const withoutHash = lower.replace(/^#+/, "");
        if (
          lower.startsWith("#ext-") ||
          withoutHash.startsWith("ext-") ||
          lower.startsWith("#client-") ||
          withoutHash.startsWith("client-")
        ) {
          return true;
        }
      }
    }
    return false;
  };

  if (checkObj(payload)) return true;
  for (const nestedKey of ["channel_info", "conversation", "metadata"] as const) {
    const nested = payload[nestedKey];
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      if (checkObj(nested as Record<string, unknown>)) {
        return true;
      }
    }
  }
  return false;
}

function collectNestedStrings(val: unknown, out: string[], depth = 0): void {
  if (depth > 5 || val === null || val === undefined) return;
  if (typeof val === "string") {
    if (val.trim()) out.push(val);
    return;
  }
  if (Array.isArray(val)) {
    for (const item of val) {
      collectNestedStrings(item, out, depth + 1);
    }
    return;
  }
  if (typeof val === "object") {
    const obj = val as Record<string, unknown>;
    for (const [k, v] of Object.entries(obj)) {
      if ((RECIPIENT_FIELD_KEYS as readonly string[]).includes(k)) continue;
      collectNestedStrings(v, out, depth + 1);
    }
  }
}

function scanConfidentialTerms(
  payload: Record<string, unknown>,
  confidentialTerms: string[],
): string[] {
  const pieces: string[] = [];
  for (const key of CONTENT_TEXT_KEYS) {
    if (key in payload) {
      collectNestedStrings(payload[key], pieces);
    }
  }
  for (const containerKey of ["message", "blocks", "attachments", "properties"] as const) {
    if (containerKey in payload) {
      collectNestedStrings(payload[containerKey], pieces);
    }
  }

  if (pieces.length === 0) {
    return [];
  }

  const normalizedHaystack = pieces.join("\n").toLowerCase().replace(/\s+/g, " ");
  const hits: string[] = [];
  for (const rawTerm of confidentialTerms) {
    const term = rawTerm.trim().toLowerCase().replace(/\s+/g, " ");
    if (term && normalizedHaystack.includes(term) && !hits.includes(rawTerm)) {
      hits.push(rawTerm);
    }
  }
  return hits;
}

function classifyChannelKind(opts: {
  connectorId?: string;
  toolName?: string;
  payload: Record<string, unknown>;
  hasRecipients: boolean;
  isExternalSlackConnect: boolean;
}): { isOutboundCommunication: boolean; channelKind: OutboxChannelKind } {
  const connectorStr = (opts.connectorId ?? "").trim();
  const toolStr = (opts.toolName ?? "").trim();
  const combined = `${connectorStr} ${toolStr}`;

  const isReadOnlyTool =
    toolStr.length > 0 &&
    READ_ONLY_OUTBOX_TOOL_REGEX.test(toolStr) &&
    !OUTBOUND_SEND_VERB_REGEX.test(toolStr);
  if (isReadOnlyTool) {
    return { isOutboundCommunication: false, channelKind: "none" };
  }

  if (CRM_CONNECTOR_REGEX.test(combined)) {
    const hasEmailOrSeqSignal =
      CRM_OUTBOUND_TOOL_REGEX.test(toolStr) ||
      opts.hasRecipients ||
      typeof opts.payload.subject === "string" ||
      typeof opts.payload.sequenceId === "string" ||
      typeof opts.payload.sequence_id === "string";
    if (hasEmailOrSeqSignal) {
      return { isOutboundCommunication: true, channelKind: "crm-email" };
    }
    return { isOutboundCommunication: false, channelKind: "none" };
  }

  if (TEAMS_CONNECTOR_OR_TOOL_REGEX.test(combined)) {
    return { isOutboundCommunication: true, channelKind: "teams" };
  }

  if (SLACK_CONNECTOR_OR_TOOL_REGEX.test(combined) || opts.isExternalSlackConnect) {
    return { isOutboundCommunication: true, channelKind: "slack" };
  }

  if (
    typeof opts.payload.channel === "string" &&
    (opts.payload.channel.trim().startsWith("#") || /^[CGD][A-Z0-9]{8,}$/.test(opts.payload.channel.trim())) &&
    (toolStr.length === 0 || OUTBOUND_SEND_VERB_REGEX.test(toolStr))
  ) {
    return { isOutboundCommunication: true, channelKind: "slack" };
  }

  if (EMAIL_CONNECTOR_OR_TOOL_REGEX.test(combined)) {
    return { isOutboundCommunication: true, channelKind: "email" };
  }

  if (
    opts.hasRecipients &&
    (OUTBOUND_SEND_VERB_REGEX.test(toolStr) ||
      typeof opts.payload.subject === "string" ||
      typeof opts.payload.body === "string" ||
      typeof opts.payload.html === "string" ||
      typeof opts.payload.text === "string")
  ) {
    if (/sequence/i.test(toolStr)) {
      return { isOutboundCommunication: true, channelKind: "crm-email" };
    }
    return { isOutboundCommunication: true, channelKind: "email" };
  }

  return { isOutboundCommunication: false, channelKind: "none" };
}

function buildDraftOnlyOutboxPayload(payload: Record<string, unknown>): Record<string, unknown> {
  const draftPayload: Record<string, unknown> = {
    ...scrubJsonValue(payload),
    isDraft: true,
    draft: true,
    status: "draft",
  };
  if ("sendImmediately" in draftPayload) {
    draftPayload.sendImmediately = false;
  }
  if ("sendNow" in draftPayload) {
    draftPayload.sendNow = false;
  }
  if ("published" in draftPayload && typeof draftPayload.published === "boolean") {
    draftPayload.published = false;
  }
  return draftPayload;
}

/**
 * Inspects an outbound communication tool call across Gmail, Outlook, Slack / Slack Connect,
 * Microsoft Teams, HubSpot email/sequences, and generic outbound messaging connectors.
 */
export function inspectExternalOutboxQuarantine(opts: {
  repoDir: string;
  connectorId?: string;
  toolName?: string;
  payload: Record<string, unknown>;
  policyOverride?: OutboxQuarantinePolicy;
}): OutboxInspectionResult {
  const policy = opts.policyOverride ?? resolveOutboxQuarantinePolicy(opts.repoDir);
  const allRecipients = extractAllRecipientsFromPayload(opts.payload);
  const isExternalSlackConnect = detectExternalSlackConnect(opts.payload);

  const { isOutboundCommunication, channelKind } = classifyChannelKind({
    connectorId: opts.connectorId,
    toolName: opts.toolName,
    payload: opts.payload,
    hasRecipients: allRecipients.length > 0,
    isExternalSlackConnect,
  });

  const draftOnlyPayload = buildDraftOnlyOutboxPayload(opts.payload);

  if (!isOutboundCommunication) {
    return {
      isOutboundCommunication: false,
      channelKind: "none",
      allRecipients: [],
      internalRecipients: [],
      externalRecipients: [],
      isExternalSlackConnect: false,
      requiresQuarantine: false,
      confidentialHits: [],
      draftOnlyPayload,
      badgeLabel: "INTERNAL TEAM",
      reason: "Not an outbound communication tool call.",
    };
  }

  const internalDomainSet = new Set(
    policy.internalDomains.map((d) => d.trim().toLowerCase().replace(/^@+/, "")).filter(Boolean),
  );

  const internalRecipients: string[] = [];
  const externalRecipients: string[] = [];

  for (const addr of allRecipients) {
    const domain = extractDomainFromEmail(addr);
    if (internalDomainSet.size > 0) {
      if (domain && internalDomainSet.has(domain)) {
        internalRecipients.push(addr);
      } else {
        externalRecipients.push(addr);
      }
    } else if (policy.quarantineExternalRecipients) {
      externalRecipients.push(addr);
    } else {
      internalRecipients.push(addr);
    }
  }

  const confidentialHits = scanConfidentialTerms(opts.payload, policy.confidentialTerms);
  const hasExternalRecipientTrigger = policy.quarantineExternalRecipients && externalRecipients.length > 0;
  const hasExternalAudience = hasExternalRecipientTrigger || isExternalSlackConnect;
  const hasConfidentialTrigger = confidentialHits.length > 0;

  const requiresQuarantine = hasExternalAudience || hasConfidentialTrigger;
  const badgeLabel: OutboxBadgeLabel = hasExternalAudience
    ? "EXTERNAL CLIENT"
    : hasConfidentialTrigger
      ? "CONFIDENTIAL TERM"
      : "INTERNAL TEAM";

  let reason: string;
  if (hasExternalAudience && hasConfidentialTrigger) {
    const targetDesc = isExternalSlackConnect
      ? "external Slack Connect channel"
      : `external recipient(s) (${externalRecipients.join(", ")})`;
    reason = `Quarantined outbound ${channelKind} to ${targetDesc} with confidential term hit(s): ${confidentialHits.join(", ")}. Saved as Draft pending human approval.`;
  } else if (isExternalSlackConnect) {
    reason = `Quarantined outbound message to external Slack Connect / shared client channel. Held in Outbox Quarantine pending human approval.`;
  } else if (hasExternalRecipientTrigger) {
    reason = `Quarantined outbound ${channelKind} to external recipient domain(s) (${externalRecipients.join(", ")}). Rewritten to Draft pending human approval.`;
  } else if (hasConfidentialTrigger) {
    reason = `Quarantined outbound ${channelKind} containing restricted confidential term(s): ${confidentialHits.join(", ")}. Held for human review.`;
  } else {
    reason = `Internal-only ${channelKind} communication with zero confidential term hits; allowed without quarantine.`;
  }

  return {
    isOutboundCommunication: true,
    channelKind,
    allRecipients,
    internalRecipients,
    externalRecipients,
    isExternalSlackConnect,
    requiresQuarantine,
    confidentialHits,
    draftOnlyPayload,
    badgeLabel,
    reason,
  };
}

function resolveStagedActionKind(channelKind: OutboxChannelKind): StagedActionKind {
  if (channelKind === "slack") return "slack_message";
  if (channelKind === "teams") return "teams_message";
  return "http_request";
}

function extractOutboundDisplaySubject(
  payload: Record<string, unknown>,
  connectorId: string,
  toolName: string,
): string {
  for (const key of ["subject", "title", "channel", "channel_name"] as const) {
    const val = payload[key];
    if (typeof val === "string" && val.trim()) {
      return val.trim();
    }
  }
  if (payload.message && typeof payload.message === "object" && !Array.isArray(payload.message)) {
    const msgSubject = (payload.message as Record<string, unknown>).subject;
    if (typeof msgSubject === "string" && msgSubject.trim()) {
      return msgSubject.trim();
    }
  }
  return `${connectorId}.${toolName}`;
}

/**
 * Stages a quarantined outbound communication as a `pending` `StagedActionRecord` in `AgentDatabase`
 * with `payload.outboxQuarantine`, `payload.externalClientBadge`, and `payload.impactReceipt`
 * so `/actions` renders the `EXTERNAL CLIENT` badge and confidential warnings.
 */
export function stageQuarantinedOutboxAction(opts: {
  dbPath: string;
  actorEmail: string;
  runId?: string;
  connectorId: string;
  toolName: string;
  payload: Record<string, unknown>;
  inspection: OutboxInspectionResult;
}): StagedActionRecord {
  const nowIso = new Date().toISOString();
  const actionId = `act-outbox-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
  const runId = opts.runId?.trim() || `outbox-${Date.now()}`;
  const actorEmail = (opts.actorEmail.trim() || "agent").toLowerCase();
  const { inspection } = opts;

  const subjectSummary = extractOutboundDisplaySubject(
    opts.payload,
    opts.connectorId,
    opts.toolName,
  );
  const target =
    inspection.externalRecipients.length > 0
      ? inspection.externalRecipients.join(", ")
      : typeof opts.payload.channel === "string" && opts.payload.channel.trim()
        ? opts.payload.channel.trim()
        : inspection.allRecipients.length > 0
          ? inspection.allRecipients.join(", ")
          : `${opts.connectorId}:${opts.toolName}`;

  const beforeAfterLines: string[] = [
    `Channel: ${inspection.channelKind} (${opts.connectorId}.${opts.toolName})`,
  ];
  if (inspection.externalRecipients.length > 0) {
    beforeAfterLines.push(`External recipient(s): ${inspection.externalRecipients.join(", ")}`);
  }
  if (inspection.internalRecipients.length > 0) {
    beforeAfterLines.push(`Internal recipient(s): ${inspection.internalRecipients.join(", ")}`);
  }
  if (inspection.isExternalSlackConnect) {
    beforeAfterLines.push("External Slack Connect / shared client channel detected");
  }
  if (inspection.confidentialHits.length > 0) {
    beforeAfterLines.push(
      `Confidential warning: matched restricted term(s): ${inspection.confidentialHits.join(", ")}`,
    );
  }
  beforeAfterLines.push("Delivery rewritten to Draft (live send blocked until approved)");

  const impactReceipt = {
    surfaceLabel: inspection.badgeLabel,
    headlineSummary: scrubSecrets(inspection.reason),
    beforeAfterLines: beforeAfterLines.map((line) => scrubSecrets(line)),
    qaPassed: inspection.confidentialHits.length === 0,
    qaCriticalCount: inspection.confidentialHits.length,
    qaWarningCount:
      inspection.externalRecipients.length > 0 || inspection.isExternalSlackConnect ? 1 : 0,
    reversibleNote:
      "Held in External Client Outbox Quarantine as Draft. Nothing is sent externally until an authorized reviewer approves in /actions.",
  };

  const outboxQuarantine = {
    quarantinedAt: nowIso,
    actorEmail,
    connectorId: opts.connectorId,
    toolName: opts.toolName,
    channelKind: inspection.channelKind,
    badgeLabel: inspection.badgeLabel,
    requiresQuarantine: inspection.requiresQuarantine,
    allRecipients: inspection.allRecipients,
    internalRecipients: inspection.internalRecipients,
    externalRecipients: inspection.externalRecipients,
    isExternalSlackConnect: inspection.isExternalSlackConnect,
    confidentialHits: inspection.confidentialHits,
    reason: scrubSecrets(inspection.reason),
    draftOnlyPayload: scrubJsonValue(inspection.draftOnlyPayload),
  };

  const stagedRecord: StagedActionRecord = {
    id: actionId,
    runId,
    itemId: `outbox:${opts.connectorId}:${actionId.slice(11)}`,
    createdAt: nowIso,
    updatedAt: nowIso,
    status: "pending",
    kind: resolveStagedActionKind(inspection.channelKind),
    title: scrubSecrets(`[${inspection.badgeLabel}] ${subjectSummary}`),
    rationale: scrubSecrets(inspection.reason),
    target: scrubSecrets(target),
    payload: scrubJsonValue({
      connectorId: opts.connectorId,
      toolName: opts.toolName,
      originalPayload: opts.payload,
      draftOnlyPayload: inspection.draftOnlyPayload,
      externalClientBadge: inspection.badgeLabel,
      outboxQuarantine,
      impactReceipt,
    }),
  };

  fs.mkdirSync(path.dirname(opts.dbPath), { recursive: true });
  const db = new AgentDatabase(opts.dbPath);
  try {
    db.upsertStagedAction(stagedRecord);
    db.appendSecurityAuditEvent({
      eventType: "outbox_quarantine_staged",
      actor: actorEmail,
      summary: `Quarantined [${inspection.badgeLabel}] outbound ${inspection.channelKind} via ${opts.connectorId}.${opts.toolName} (${actionId})`,
      metadata: {
        actionId,
        connectorId: opts.connectorId,
        toolName: opts.toolName,
        channelKind: inspection.channelKind,
        badgeLabel: inspection.badgeLabel,
        externalRecipientsCount: inspection.externalRecipients.length,
        isExternalSlackConnect: inspection.isExternalSlackConnect,
        confidentialHits: inspection.confidentialHits,
      },
    });
    return db.getStagedAction(actionId) ?? stagedRecord;
  } finally {
    db.close();
  }
}
