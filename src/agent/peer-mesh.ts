import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { assertSafeExternalUrl, safeExternalFetch } from "../security/network-guard.ts";
import { scrubJsonValue, scrubSecrets } from "../security/redact.ts";
import type { AgentItemRecord, RunRecord } from "../storage/db.ts";

export interface PeerAgentSpec {
  slug: string;
  name: string;
  url: string;
  platform?: string;
  secretEnvVar?: string;
  enabled?: boolean;
  addedAt: string;
}

export interface PeersConfigFile {
  peers: PeerAgentSpec[];
}

export interface PeerMeshStatePayload {
  agent: {
    slug: string;
    name: string;
    platform: string;
  };
  latestRun: RunRecord | null;
  items: AgentItemRecord[];
  exportedAt: string;
}

export interface MeshAuthVerification {
  valid: boolean;
  fromAgent?: string;
  reason?: string;
}

export function peersConfigPath(repoDir: string): string {
  return path.join(repoDir, "agent", "peers.json");
}

export function loadPeersConfig(repoDir: string): PeersConfigFile {
  const filePath = peersConfigPath(repoDir);
  if (!fs.existsSync(filePath)) {
    return { peers: [] };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<PeersConfigFile>;
    return { peers: Array.isArray(parsed.peers) ? parsed.peers : [] };
  } catch {
    return { peers: [] };
  }
}

export function savePeersConfig(repoDir: string, cfg: PeersConfigFile): string {
  const filePath = peersConfigPath(repoDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(cfg, null, 2)}\n`, "utf8");
  return filePath;
}

export function upsertPeerAgent(
  repoDir: string,
  input: {
    slug: string;
    name?: string;
    url: string;
    platform?: string;
    secretEnvVar?: string;
  },
): PeerAgentSpec {
  const cleanSlug = input.slug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!cleanSlug) {
    throw new Error("Peer slug cannot be empty.");
  }
  const cleanUrl = assertSafeExternalUrl(input.url.trim()).toString().replace(/\/+$/, "");

  const cfg = loadPeersConfig(repoDir);
  const existingIdx = cfg.peers.findIndex((p) => p.slug === cleanSlug);
  const entry: PeerAgentSpec = {
    slug: cleanSlug,
    name: (input.name ?? cleanSlug).trim() || cleanSlug,
    url: cleanUrl,
    platform: input.platform?.trim() || "remote",
    secretEnvVar: input.secretEnvVar?.trim() || "AGENT_MESH_SECRET",
    enabled: true,
    addedAt: existingIdx >= 0 ? cfg.peers[existingIdx]!.addedAt : new Date().toISOString(),
  };

  if (existingIdx >= 0) {
    cfg.peers[existingIdx] = entry;
  } else {
    cfg.peers.push(entry);
  }
  savePeersConfig(repoDir, cfg);
  return entry;
}

export function removePeerAgent(repoDir: string, slug: string): boolean {
  const cfg = loadPeersConfig(repoDir);
  const before = cfg.peers.length;
  cfg.peers = cfg.peers.filter((p) => p.slug !== slug.trim().toLowerCase());
  savePeersConfig(repoDir, cfg);
  return cfg.peers.length < before;
}

export function resolveMeshSecret(explicitEnvVar?: string): string {
  return (
    (explicitEnvVar ? process.env[explicitEnvVar] : undefined) ??
    process.env.AGENT_MESH_SECRET ??
    process.env.INBOUND_WEBHOOK_SECRET ??
    ""
  ).trim();
}

/**
 * Generates timestamped HMAC-SHA256 headers so agents running on completely separate VMs or
 * cloud platforms (DigitalOcean <-> GCP <-> Render <-> Railway <-> Fly.io) can communicate
 * securely over HTTPS without VPC peering.
 */
export function buildMeshAuthHeaders(opts: {
  fromSlug: string;
  method: "GET" | "POST";
  pathname: string;
  rawBody?: string;
  secret: string;
  nowEpochSeconds?: number;
}): Record<string, string> {
  const ts = String(opts.nowEpochSeconds ?? Math.floor(Date.now() / 1000));
  const bodyHash = crypto
    .createHash("sha256")
    .update(opts.rawBody ?? "", "utf8")
    .digest("hex");
  const canonical = `${ts}.${opts.fromSlug}.${opts.method.toUpperCase()}.${opts.pathname}.${bodyHash}`;
  const sig = crypto.createHmac("sha256", opts.secret.trim()).update(canonical, "utf8").digest("hex");
  return {
    "X-Liftoff-Mesh-From": opts.fromSlug,
    "X-Liftoff-Mesh-Timestamp": ts,
    "X-Liftoff-Mesh-Signature": `sha256=${sig}`,
  };
}

function getHeader(headers: http.IncomingHttpHeaders, key: string): string {
  const raw = headers[key.toLowerCase()];
  if (Array.isArray(raw)) return (raw[0] ?? "").trim();
  return (raw ?? "").trim();
}

export function verifyMeshRequest(opts: {
  method: string;
  pathname: string;
  rawBody: string;
  headers: http.IncomingHttpHeaders;
  secret: string;
  nowEpochSeconds?: number;
  toleranceSeconds?: number;
}): MeshAuthVerification {
  const secret = opts.secret.trim();
  if (!secret) {
    return {
      valid: false,
      reason: "AGENT_MESH_SECRET is not configured on this instance.",
    };
  }

  const fromSlug = getHeader(opts.headers, "x-liftoff-mesh-from") || "peer";
  const tsRaw = getHeader(opts.headers, "x-liftoff-mesh-timestamp");
  const sigHeader = getHeader(opts.headers, "x-liftoff-mesh-signature");
  if (!tsRaw || !sigHeader.startsWith("sha256=")) {
    return {
      valid: false,
      reason: "Missing X-Liftoff-Mesh-Timestamp or X-Liftoff-Mesh-Signature header.",
    };
  }

  const tsNum = Number.parseInt(tsRaw, 10);
  const nowSec = opts.nowEpochSeconds ?? Math.floor(Date.now() / 1000);
  const tolerance = opts.toleranceSeconds ?? 300;
  if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > tolerance) {
    return {
      valid: false,
      reason: "Mesh request timestamp outside 5-minute replay window.",
    };
  }

  const bodyHash = crypto.createHash("sha256").update(opts.rawBody, "utf8").digest("hex");
  const canonical = `${tsRaw}.${fromSlug}.${opts.method.toUpperCase()}.${opts.pathname}.${bodyHash}`;
  const expectedHex = crypto.createHmac("sha256", secret).update(canonical, "utf8").digest("hex");
  const providedHex = sigHeader.slice("sha256=".length).trim().toLowerCase();

  const a = Buffer.from(expectedHex, "utf8");
  const b = Buffer.from(providedHex, "utf8");
  if (a.byteLength !== b.byteLength || !crypto.timingSafeEqual(a, b)) {
    return {
      valid: false,
      reason: "Mesh HMAC-SHA256 signature mismatch.",
    };
  }

  return { valid: true, fromAgent: scrubSecrets(fromSlug) };
}

/**
 * Pulls pre-analyzed items and latest run state from a peer LiftOff agent on another VM or cloud.
 */
export async function fetchPeerAgentState(opts: {
  fromSlug: string;
  peerUrl: string;
  secret: string;
  onlyActionRequired?: boolean;
  limit?: number;
}): Promise<PeerMeshStatePayload> {
  const base = opts.peerUrl.trim().replace(/\/+$/, "");
  const pathname = "/api/mesh/state";
  const qs = new URLSearchParams();
  if (opts.onlyActionRequired) qs.set("action_required", "1");
  if (opts.limit) qs.set("limit", String(opts.limit));
  const fullUrl = `${base}${pathname}${qs.toString() ? `?${qs.toString()}` : ""}`;

  const authHeaders = buildMeshAuthHeaders({
    fromSlug: opts.fromSlug,
    method: "GET",
    pathname,
    rawBody: "",
    secret: opts.secret,
  });

  const resp = await safeExternalFetch(fullUrl, {
    method: "GET",
    headers: {
      Accept: "application/json",
      ...authHeaders,
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (!resp.ok) {
    throw new Error(`Peer agent at ${base} returned HTTP ${resp.status}`);
  }
  return (await resp.json()) as PeerMeshStatePayload;
}

/**
 * Pushes a cross-VM / cross-platform task, alert, or handoff event to another LiftOff agent
 * (for example, DigitalOcean GTM agent -> Render / Railway Renewal agent) and optionally wakes it up.
 */
export async function dispatchToPeerAgent(opts: {
  fromSlug: string;
  peerUrl: string;
  secret: string;
  subject: string;
  summary: string;
  priority?: "critical" | "high" | "medium" | "low";
  data?: Record<string, unknown>;
  triggerImmediateRun?: boolean;
}): Promise<{ accepted: boolean; eventId: string; triggeredRun: boolean }> {
  const base = opts.peerUrl.trim().replace(/\/+$/, "");
  const pathname = "/api/mesh/dispatch";
  const bodyObj = scrubJsonValue({
    fromAgent: opts.fromSlug,
    title: opts.subject,
    summary: opts.summary,
    priority: opts.priority ?? "high",
    ...(opts.data ?? {}),
  });
  const rawBody = JSON.stringify(bodyObj);
  const authHeaders = buildMeshAuthHeaders({
    fromSlug: opts.fromSlug,
    method: "POST",
    pathname,
    rawBody,
    secret: opts.secret,
  });

  const fullUrl = `${base}${pathname}${opts.triggerImmediateRun ? "?trigger=1" : ""}`;
  const resp = await safeExternalFetch(fullUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders,
    },
    body: rawBody,
    signal: AbortSignal.timeout(20_000),
  });
  if (!resp.ok) {
    throw new Error(`Peer dispatch to ${base} failed with HTTP ${resp.status}`);
  }
  return (await resp.json()) as { accepted: boolean; eventId: string; triggeredRun: boolean };
}
