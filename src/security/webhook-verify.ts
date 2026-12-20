import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type http from "node:http";
import { scrubJsonValue, scrubSecrets } from "./redact.ts";
import type { StorageAdapter } from "../storage/index.ts";

export interface WebhookVerificationResult {
  valid: boolean;
  scheme:
    | "liftoff-v1"
    | "hmac-sha256"
    | "slack-v0"
    | "teams-hmac"
    | "stripe-v1"
    | "shared-secret"
    | "unverified";
  reason?: string;
}

export interface InboundWebhookEnvelope {
  eventId: string;
  sourceId: string;
  receivedAt: string;
  verifiedScheme: WebhookVerificationResult["scheme"];
  payload: Record<string, unknown>;
}

function timingSafeMatchHexOrString(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  if (a.byteLength !== b.byteLength || a.byteLength === 0) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function getHeader(headers: http.IncomingHttpHeaders, name: string): string {
  const lower = name.toLowerCase();
  const direct = headers[lower];
  if (direct !== undefined) {
    if (Array.isArray(direct)) return (direct[0] ?? "").trim();
    return direct.trim();
  }
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower && v !== undefined) {
      if (Array.isArray(v)) return (v[0] ?? "").trim();
      return v.trim();
    }
  }
  return "";
}

/**
 * Produces outbound cryptographic HMAC-SHA256 webhook headers including both standard
 * `x-hub-signature-256` and timestamped replay-protected `x-liftoff-signature` (`t=<epoch>,v1=<hex>`).
 */
export function signOutboundWebhookHeaders(
  rawBody: string,
  secret: string,
  nowEpochSeconds?: number,
): Record<string, string> {
  const cleanSecret = secret.trim();
  if (!cleanSecret) {
    throw new Error("Webhook signing secret cannot be empty.");
  }
  const ts = Math.floor(nowEpochSeconds ?? Math.floor(Date.now() / 1000));
  const hubHex = crypto.createHmac("sha256", cleanSecret).update(rawBody, "utf8").digest("hex");
  const liftoffHex = crypto
    .createHmac("sha256", cleanSecret)
    .update(`${ts}.${rawBody}`, "utf8")
    .digest("hex");
  return {
    "x-hub-signature-256": `sha256=${hubHex}`,
    "x-liftoff-signature": `t=${ts},v1=${liftoffHex}`,
  };
}

/**
 * Verifies cryptographic webhook signatures across common enterprise & GTM tools
 * (GitHub, Clay, HubSpot, Zendesk, Slack `v0=`, Stripe `t=...,v1=...`, or constant-time shared token)
 * with zero external npm dependencies.
 */
export function verifyInboundWebhookSignature(opts: {
  rawBody: string;
  headers: http.IncomingHttpHeaders;
  secret: string;
  nowEpochSeconds?: number;
  toleranceSeconds?: number;
}): WebhookVerificationResult {
  const secret = opts.secret.trim();
  if (!secret) {
    return {
      valid: false,
      scheme: "unverified",
      reason: "Webhook signing secret is not configured on server.",
    };
  }

  const nowSec = opts.nowEpochSeconds ?? Math.floor(Date.now() / 1000);
  const tolerance = opts.toleranceSeconds ?? 300;

  // 0. LiftOff timestamped HMAC (`X-Liftoff-Signature: t=1700000000,v1=<hex>`)
  const liftoffSig = getHeader(opts.headers, "x-liftoff-signature");
  if (liftoffSig) {
    const parts: Record<string, string> = {};
    for (const kv of liftoffSig.split(",")) {
      const idx = kv.indexOf("=");
      if (idx > 0) {
        const k = kv.slice(0, idx).trim();
        const v = kv.slice(idx + 1).trim().toLowerCase();
        if (k) {
          parts[k] = v;
        }
      }
    }
    const rawTs = parts.t ?? "";
    const rawV1 = parts.v1 ?? "";
    if (!/^\d+$/.test(rawTs) || !/^[0-9a-f]{64}$/.test(rawV1)) {
      return {
        valid: false,
        scheme: "liftoff-v1",
        reason: "Malformed X-Liftoff-Signature header (expected t=<epoch>,v1=<hex>).",
      };
    }
    const tsNum = Number.parseInt(rawTs, 10);
    if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > tolerance) {
      return {
        valid: false,
        scheme: "liftoff-v1",
        reason: "LiftOff webhook timestamp outside replay tolerance window.",
      };
    }
    const computed = crypto
      .createHmac("sha256", secret)
      .update(`${rawTs}.${opts.rawBody}`, "utf8")
      .digest("hex");
    return timingSafeMatchHexOrString(computed, rawV1)
      ? { valid: true, scheme: "liftoff-v1" }
      : { valid: false, scheme: "liftoff-v1", reason: "LiftOff v1 HMAC-SHA256 signature mismatch." };
  }

  // 1. Slack Events API (`X-Slack-Signature: v0=<hex>` + `X-Slack-Request-Timestamp`)
  const slackSig = getHeader(opts.headers, "x-slack-signature");
  const slackTs = getHeader(opts.headers, "x-slack-request-timestamp");
  if (slackSig.startsWith("v0=") && slackTs) {
    const tsNum = Number.parseInt(slackTs, 10);
    if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > tolerance) {
      return {
        valid: false,
        scheme: "slack-v0",
        reason: "Slack webhook timestamp outside replay tolerance window.",
      };
    }
    const baseString = `v0:${slackTs}:${opts.rawBody}`;
    const computed = `v0=${crypto.createHmac("sha256", secret).update(baseString, "utf8").digest("hex")}`;
    return timingSafeMatchHexOrString(computed, slackSig)
      ? { valid: true, scheme: "slack-v0" }
      : { valid: false, scheme: "slack-v0", reason: "Slack HMAC-SHA256 signature mismatch." };
  }

  // 2. Stripe-style timestamped HMAC (`Stripe-Signature: t=1700000000,v1=<hex>`)
  const stripeSig = getHeader(opts.headers, "stripe-signature");
  if (stripeSig) {
    const parts: Record<string, string> = {};
    for (const kv of stripeSig.split(",")) {
      const idx = kv.indexOf("=");
      if (idx > 0) {
        const k = kv.slice(0, idx).trim();
        const v = kv.slice(idx + 1).trim().toLowerCase();
        if (k) {
          parts[k] = v;
        }
      }
    }
    const rawTs = parts.t ?? "";
    const rawV1 = parts.v1 ?? "";
    if (!/^\d+$/.test(rawTs) || !/^[0-9a-f]{64}$/.test(rawV1)) {
      return {
        valid: false,
        scheme: "stripe-v1",
        reason: "Malformed Stripe-Signature header (expected t=<epoch>,v1=<hex>).",
      };
    }
    const tsNum = Number.parseInt(rawTs, 10);
    if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > tolerance) {
      return {
        valid: false,
        scheme: "stripe-v1",
        reason: "Stripe webhook timestamp outside replay tolerance window.",
      };
    }
    const computed = crypto
      .createHmac("sha256", secret)
      .update(`${rawTs}.${opts.rawBody}`, "utf8")
      .digest("hex");
    return timingSafeMatchHexOrString(computed, rawV1)
      ? { valid: true, scheme: "stripe-v1" }
      : { valid: false, scheme: "stripe-v1", reason: "Stripe v1 HMAC-SHA256 mismatch." };
  }

  // 3. Standard HMAC-SHA256 (`X-Hub-Signature-256`, `X-Webhook-Signature`, `X-Clay-Signature`, `X-Zendesk-Webhook-Signature`)
  const hmacHeader =
    getHeader(opts.headers, "x-hub-signature-256") ||
    getHeader(opts.headers, "x-webhook-signature") ||
    getHeader(opts.headers, "x-clay-signature");
  if (hmacHeader) {
    const normalized = hmacHeader.startsWith("sha256=")
      ? hmacHeader.slice("sha256=".length).trim().toLowerCase()
      : hmacHeader.trim().toLowerCase();
    const computedHex = crypto.createHmac("sha256", secret).update(opts.rawBody, "utf8").digest("hex");
    return timingSafeMatchHexOrString(computedHex, normalized)
      ? { valid: true, scheme: "hmac-sha256" }
      : { valid: false, scheme: "hmac-sha256", reason: "HMAC-SHA256 signature mismatch." };
  }

  // 4. Microsoft Teams Outgoing Webhook (`Authorization: HMAC <base64>`) or shared token (`Bearer <secret>` / `X-Webhook-Secret`)
  const authHeader = getHeader(opts.headers, "authorization");
  if (authHeader.toLowerCase().startsWith("hmac ")) {
    const providedB64 = authHeader.slice(5).trim();
    const computedUtf8 = crypto.createHmac("sha256", secret).update(opts.rawBody, "utf8").digest("base64");
    const decodedKey = Buffer.from(secret, "base64");
    const computedB64Key =
      decodedKey.byteLength > 0
        ? crypto.createHmac("sha256", decodedKey).update(opts.rawBody, "utf8").digest("base64")
        : "";
    if (
      timingSafeMatchHexOrString(computedUtf8, providedB64) ||
      (computedB64Key && timingSafeMatchHexOrString(computedB64Key, providedB64))
    ) {
      return { valid: true, scheme: "teams-hmac" };
    }
    return { valid: false, scheme: "teams-hmac", reason: "Microsoft Teams HMAC-SHA256 mismatch." };
  }
  const bearerToken = authHeader.toLowerCase().startsWith("bearer ")
    ? authHeader.slice(7).trim()
    : "";
  const sharedToken =
    getHeader(opts.headers, "x-webhook-secret") ||
    getHeader(opts.headers, "x-clay-webhook-secret") ||
    bearerToken;
  if (sharedToken) {
    return timingSafeMatchHexOrString(secret, sharedToken)
      ? { valid: true, scheme: "shared-secret" }
      : { valid: false, scheme: "shared-secret", reason: "Shared webhook secret mismatch." };
  }

  return {
    valid: false,
    scheme: "unverified",
    reason:
      "Missing webhook signature or secret header (expected X-Liftoff-Signature, X-Hub-Signature-256, X-Webhook-Signature, X-Slack-Signature, Stripe-Signature, or X-Webhook-Secret).",
  };
}

export function sanitizeWebhookSourceId(raw: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return clean || "default";
}

export function inboundWebhookLocalPath(dataDir: string, sourceId: string): string {
  return path.join(dataDir, "inbound-webhooks", `${sanitizeWebhookSourceId(sourceId)}.jsonl`);
}

export function inboundWebhookStorageKey(sourceId: string): string {
  return `webhooks/inbound/${sanitizeWebhookSourceId(sourceId)}.jsonl`;
}

/**
 * Scrubs any accidentally leaked API keys from the inbound payload and appends the verified
 * event to both local disk and optional object storage so scheduled or triggered runs can process it.
 */
export async function appendInboundWebhookEvent(opts: {
  dataDir: string;
  storage?: StorageAdapter;
  sourceId: string;
  scheme: WebhookVerificationResult["scheme"];
  payload: unknown;
}): Promise<InboundWebhookEnvelope> {
  const cleanSource = sanitizeWebhookSourceId(opts.sourceId);
  const objPayload =
    opts.payload && typeof opts.payload === "object" && !Array.isArray(opts.payload)
      ? (opts.payload as Record<string, unknown>)
      : { value: opts.payload };

  const envelope: InboundWebhookEnvelope = {
    eventId: `wh-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,
    sourceId: cleanSource,
    receivedAt: new Date().toISOString(),
    verifiedScheme: opts.scheme,
    payload: scrubJsonValue(objPayload),
  };

  const line = `${JSON.stringify(envelope)}\n`;
  const filePath = inboundWebhookLocalPath(opts.dataDir, cleanSource);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const maxLocalLines = Math.max(
    50,
    Number.parseInt(process.env.WEBHOOK_LOCAL_MAX_LINES ?? "1000", 10) || 1000,
  );
  if (fs.existsSync(filePath)) {
    const existingLines = fs.readFileSync(filePath, "utf8").split(/\r?\n/).filter(Boolean);
    if (existingLines.length >= maxLocalLines) {
      const rotated = [...existingLines.slice(-(maxLocalLines - 1)), JSON.stringify(envelope)];
      fs.writeFileSync(filePath, `${rotated.join("\n")}\n`, "utf8");
    } else {
      fs.appendFileSync(filePath, line, "utf8");
    }
  } else {
    fs.appendFileSync(filePath, line, "utf8");
  }

  if (opts.storage && opts.storage.kind !== "none") {
    const key = inboundWebhookStorageKey(cleanSource);
    const existing = await opts.storage.getObject(key);
    const prevText = existing ? existing.data.toString("utf8") : "";
    // Bound remote queue to most recent 500 lines
    const lines = prevText.split(/\r?\n/).filter(Boolean).slice(-499);
    lines.push(JSON.stringify(envelope));
    await opts.storage.putObject(key, `${lines.join("\n")}\n`, {
      contentType: "application/x-ndjson",
    });
  }

  return envelope;
}

export async function readInboundWebhookEvents(opts: {
  dataDir: string;
  storage?: StorageAdapter;
  sourceId: string;
}): Promise<InboundWebhookEnvelope[]> {
  const cleanSource = sanitizeWebhookSourceId(opts.sourceId);
  const byId = new Map<string, InboundWebhookEnvelope>();

  const parseJsonl = (raw: string) => {
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as InboundWebhookEnvelope;
        if (parsed.eventId && parsed.payload) {
          byId.set(parsed.eventId, {
            ...parsed,
            sourceId: scrubSecrets(parsed.sourceId ?? cleanSource),
          });
        }
      } catch {
        // Ignore malformed line
      }
    }
  };

  const localFile = inboundWebhookLocalPath(opts.dataDir, cleanSource);
  if (fs.existsSync(localFile)) {
    parseJsonl(fs.readFileSync(localFile, "utf8"));
  }

  if (opts.storage && opts.storage.kind !== "none") {
    try {
      const remote = await opts.storage.getObject(inboundWebhookStorageKey(cleanSource));
      if (remote) {
        parseJsonl(remote.data.toString("utf8"));
      }
    } catch {
      // Non-fatal if remote object not created yet
    }
  }

  return [...byId.values()].sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
}
