import crypto from "node:crypto";
import type http from "node:http";
import type { AgentConfig } from "../config.ts";
import { buildHardenedSecurityHeaders } from "../security/defense-layers.ts";
import { scrubSecrets } from "../security/redact.ts";
import { authenticateRequest, type ViewerContext } from "../server/auth.ts";
import {
  loadTeamMultiplayerState,
  resolveViewerWithMultiplayerRole,
} from "../server/multiplayer.ts";
import { createStorageAdapter, type StorageAdapter } from "../storage/index.ts";
import {
  handleMcpJsonRpcMessage,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type McpServerContextOptions,
} from "./server.ts";

export type McpServerContext = McpServerContextOptions;

export interface StreamableHttpMcpOptions {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  rawBody?: string;
  config: AgentConfig;
  mcpCtx?: McpServerContext;
  storage?: StorageAdapter;
  resolveViewer?: (viewer: ViewerContext) => Promise<ViewerContext> | ViewerContext;
  onAuthFailure?: () => void;
  onAuthSuccess?: () => void;
}

interface McpSessionState {
  sessionId: string;
  createdAt: string;
  lastSeenAt: string;
  lastSeenMs: number;
  viewerEmail: string;
}

const STREAMABLE_MCP_PROTOCOL_VERSION = "2025-03-26";
const MAX_SESSIONS = 2_000;
export const MCP_SESSION_IDLE_TTL_MS = 30 * 60 * 1_000;
export const MAX_JSONRPC_BATCH_SIZE = 20;
const MAX_MCP_BODY_BYTES = 2 * 1024 * 1024;

const activeMcpSessions = new Map<string, McpSessionState>();

export function clearActiveMcpSessionsForTests(): void {
  activeMcpSessions.clear();
}

function pruneExpiredMcpSessions(nowMs = Date.now()): void {
  for (const [key, session] of activeMcpSessions.entries()) {
    if (nowMs - session.lastSeenMs > MCP_SESSION_IDLE_TTL_MS) {
      activeMcpSessions.delete(key);
    }
  }
}

/**
 * Builds an RFC 9728 OAuth 2.0 Protected Resource Metadata descriptor
 * (`/.well-known/oauth-protected-resource`) for remote MCP connectors.
 */
export function buildOAuthProtectedResourceMetadata(
  baseUrl: string,
): Record<string, unknown> {
  const trimmed = baseUrl.trim() || "http://127.0.0.1:8080";
  const cleanBase = trimmed.replace(/\/+$/, "");
  const originBase = cleanBase.endsWith("/mcp")
    ? cleanBase.slice(0, -4)
    : cleanBase;
  const resourceUrl = `${originBase}/mcp`;

  return {
    resource: resourceUrl,
    authorization_servers: [originBase],
    bearer_methods_supported: ["header"],
    scopes_supported: ["mcp:tools", "mcp:read", "mcp:write"],
    resource_name: "LiftOff Streamable HTTP MCP Server",
    resource_documentation: resourceUrl,
  };
}

function getHeaderCaseInsensitive(
  req: http.IncomingMessage,
  headerName: string,
): string | undefined {
  const headers = req.headers ?? {};
  const lower = headerName.toLowerCase();
  const direct = headers[lower];
  if (typeof direct === "string") return direct;
  if (Array.isArray(direct)) return direct[0];

  for (const [key, val] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) {
      if (typeof val === "string") return val;
      if (Array.isArray(val)) return val[0];
    }
  }
  return undefined;
}

function constantTimeTokenMatch(candidate: string, expected: string): boolean {
  const bufA = Buffer.from(candidate, "utf8");
  const bufB = Buffer.from(expected, "utf8");
  if (bufA.byteLength !== bufB.byteLength) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function isTrustProxyHeadersEnabled(config: AgentConfig): boolean {
  const uiCfg = config.ui as AgentConfig["ui"] & { trustProxyHeaders?: boolean };
  if (typeof uiCfg.trustProxyHeaders === "boolean" && uiCfg.trustProxyHeaders) {
    return true;
  }
  return ["1", "true", "yes", "on"].includes(
    (process.env.UI_TRUST_PROXY_HEADERS ?? "").trim().toLowerCase(),
  );
}

function inferRequestBaseUrl(
  req: http.IncomingMessage,
  config: AgentConfig,
): string {
  const trustProxy = isTrustProxyHeadersEnabled(config);
  const forwardedProto = trustProxy
    ? getHeaderCaseInsensitive(req, "x-forwarded-proto")
        ?.split(",")[0]
        ?.trim()
    : undefined;
  const proto =
    forwardedProto === "https" || forwardedProto === "http"
      ? forwardedProto
      : "http";
  const forwardedHost = trustProxy
    ? getHeaderCaseInsensitive(req, "x-forwarded-host")
        ?.split(",")[0]
        ?.trim()
    : undefined;
  const host =
    forwardedHost ||
    getHeaderCaseInsensitive(req, "host")?.trim() ||
    `127.0.0.1:${config.ui.port}`;
  return `${proto}://${host}`;
}

function buildCorsHeaders(req: http.IncomingMessage): Record<string, string> {
  const configuredRaw = process.env.UI_CORS_ORIGIN?.trim() ?? "";
  if (!configuredRaw) {
    return {};
  }
  const requestOrigin = getHeaderCaseInsensitive(req, "origin")?.trim();
  const allowedList = configuredRaw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

  let allowOrigin: string | undefined;
  if (allowedList.includes("*")) {
    allowOrigin = "*";
  } else if (requestOrigin && allowedList.includes(requestOrigin)) {
    allowOrigin = requestOrigin;
  } else if (!requestOrigin && allowedList.length === 1) {
    allowOrigin = allowedList[0];
  }

  if (!allowOrigin) {
    return { Vary: "Origin" };
  }

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Authorization, Content-Type, Accept, Mcp-Session-Id, Last-Event-ID, MCP-Protocol-Version",
    "Access-Control-Expose-Headers": "Mcp-Session-Id, WWW-Authenticate",
    "Access-Control-Max-Age": "86400",
    ...(allowOrigin === "*" ? {} : { Vary: "Origin" }),
  };
}

function normalizeNormalizedHeadersRequest(
  req: http.IncomingMessage,
): http.IncomingMessage {
  const normalized: http.IncomingHttpHeaders = {};
  for (const [k, v] of Object.entries(req.headers ?? {})) {
    normalized[k.toLowerCase()] = v;
  }
  return Object.assign(Object.create(req), {
    headers: normalized,
    socket: req.socket,
  }) as http.IncomingMessage;
}

function authenticateMcpCall(
  req: http.IncomingMessage,
  config: AgentConfig,
): { authorized: boolean; viewer: ViewerContext | null } {
  const normReq = normalizeNormalizedHeadersRequest(req);
  const viewer = authenticateRequest(normReq, config.ui);
  if (viewer) {
    return { authorized: true, viewer };
  }

  const authHeader = getHeaderCaseInsensitive(req, "authorization")?.trim();
  const configuredToken = config.ui.authToken?.trim();
  if (authHeader && configuredToken) {
    if (authHeader.toLowerCase().startsWith("bearer ")) {
      const provided = authHeader.slice(7).trim();
      if (constantTimeTokenMatch(provided, configuredToken)) {
        const isAdmin =
          config.ui.adminEmails.size === 0 ||
          config.ui.adminEmails.has("token-user@authenticated");
        return {
          authorized: true,
          viewer: {
            email: "token-user@authenticated",
            role: isAdmin ? "admin" : "viewer",
            isAdmin,
            canEdit: isAdmin,
            via: "token",
          },
        };
      }
    }
  }

  // Fail closed across all auth modes whenever neither authenticateRequest() nor Bearer token matched.
  return { authorized: false, viewer: null };
}

function resolveOrAssignSessionId(
  req: http.IncomingMessage,
  viewerEmail: string,
  nowMs = Date.now(),
): string {
  pruneExpiredMcpSessions(nowMs);
  const normalizedViewer = viewerEmail.trim().toLowerCase();
  const incoming = getHeaderCaseInsensitive(req, "mcp-session-id")?.trim();
  const nowIso = new Date(nowMs).toISOString();

  // Strictly only honor server-generated sessions already present in activeMcpSessions and owned by the same viewerEmail
  if (incoming && /^[A-Za-z0-9._:-]{1,128}$/.test(incoming)) {
    const existing = activeMcpSessions.get(incoming);
    if (existing && existing.viewerEmail.toLowerCase() === normalizedViewer) {
      activeMcpSessions.delete(incoming);
      activeMcpSessions.set(incoming, {
        ...existing,
        lastSeenAt: nowIso,
        lastSeenMs: nowMs,
      });
      return incoming;
    }
  }

  while (activeMcpSessions.size >= MAX_SESSIONS) {
    const oldestKey = activeMcpSessions.keys().next().value;
    if (oldestKey === undefined) break;
    activeMcpSessions.delete(oldestKey);
  }

  const freshSessionId = `mcp-${crypto.randomUUID()}`;
  activeMcpSessions.set(freshSessionId, {
    sessionId: freshSessionId,
    createdAt: nowIso,
    lastSeenAt: nowIso,
    lastSeenMs: nowMs,
    viewerEmail,
  });

  return freshSessionId;
}

function readRawRequestBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      totalBytes += buf.byteLength;
      if (totalBytes > MAX_MCP_BODY_BYTES) {
        reject(new Error("MCP JSON-RPC payload exceeded 2 MB limit."));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", reject);
  });
}

function isValidJsonRpcRequestObject(value: unknown): value is JsonRpcRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    candidate.jsonrpc === "2.0" &&
    typeof candidate.method === "string" &&
    candidate.method.trim().length > 0
  );
}

function sendJsonResponse(
  res: http.ServerResponse,
  status: number,
  payload: unknown,
  extraHeaders: Record<string, string>,
): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...buildHardenedSecurityHeaders(),
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function sendUnauthorizedResponse(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  config: AgentConfig,
  corsHeaders: Record<string, string>,
): void {
  const baseUrl = inferRequestBaseUrl(req, config);
  const resourceMetadataUrl = `${baseUrl}/.well-known/oauth-protected-resource`;
  sendJsonResponse(
    res,
    401,
    {
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32001,
        message: "Unauthorized: valid Bearer token or identity header required.",
      },
    },
    {
      ...corsHeaders,
      "WWW-Authenticate": `Bearer realm="liftoff-mcp", resource_metadata="${resourceMetadataUrl}"`,
    },
  );
}

export async function handleStreamableHttpMcpRequest(
  opts: StreamableHttpMcpOptions,
): Promise<void> {
  const { req, res, config } = opts;
  const method = (req.method ?? "GET").toUpperCase();
  const corsHeaders = buildCorsHeaders(req);
  const rawUrl = req.url ?? "/mcp";
  const pathname = rawUrl.split("?")[0] || "/mcp";

  // 1. CORS preflight
  if (method === "OPTIONS") {
    res.writeHead(204, {
      ...buildHardenedSecurityHeaders(),
      ...corsHeaders,
    });
    res.end();
    return;
  }

  // Optional convenience route for RFC 9728 metadata if delegated directly
  if (
    method === "GET" &&
    pathname === "/.well-known/oauth-protected-resource"
  ) {
    const metadata = buildOAuthProtectedResourceMetadata(
      inferRequestBaseUrl(req, config),
    );
    sendJsonResponse(res, 200, metadata, corsHeaders);
    return;
  }

  // 2. Authenticate all /mcp session & RPC methods (GET, POST, DELETE) fail-closed
  const authResult = authenticateMcpCall(req, config);
  if (!authResult.authorized || !authResult.viewer) {
    opts.onAuthFailure?.();
    sendUnauthorizedResponse(req, res, config, corsHeaders);
    return;
  }
  opts.onAuthSuccess?.();

  let effectiveViewer = opts.mcpCtx?.viewer ?? authResult.viewer;
  if (!opts.mcpCtx?.viewer) {
    if (opts.resolveViewer) {
      effectiveViewer = await opts.resolveViewer(authResult.viewer);
    } else {
      const storage = opts.storage ?? createStorageAdapter(config);
      const teamState = await loadTeamMultiplayerState(storage, config);
      effectiveViewer = resolveViewerWithMultiplayerRole(authResult.viewer, teamState);
    }
  }
  const viewerEmail = effectiveViewer.email || "mcp-client@authenticated";

  // 3. DELETE /mcp -> closes active Mcp-Session-Id session with 200 (or 403 if owned by a different non-admin principal)
  if (method === "DELETE") {
    pruneExpiredMcpSessions();
    const incomingSessionId = getHeaderCaseInsensitive(
      req,
      "mcp-session-id",
    )?.trim();
    const existing = incomingSessionId
      ? activeMcpSessions.get(incomingSessionId)
      : undefined;
    if (
      existing &&
      existing.viewerEmail.toLowerCase() !== viewerEmail.toLowerCase() &&
      !effectiveViewer.isAdmin
    ) {
      sendJsonResponse(
        res,
        403,
        {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32003,
            message: "Forbidden: Mcp-Session-Id belongs to a different authenticated user.",
          },
        },
        corsHeaders,
      );
      return;
    }
    const closed =
      incomingSessionId && existing
        ? activeMcpSessions.delete(incomingSessionId)
        : false;
    sendJsonResponse(
      res,
      200,
      {
        ok: true,
        closed,
        sessionId: incomingSessionId ?? null,
        existed: closed,
      },
      corsHeaders,
    );
    return;
  }

  // 4. GET /mcp -> server discovery JSON when Accept: application/json (without text/event-stream);
  //    405 Method Not Allowed for standalone SSE streams per MCP Streamable HTTP 2025-03-26 spec.
  if (method === "GET") {
    const accept = (getHeaderCaseInsensitive(req, "accept") ?? "").toLowerCase();

    if (
      accept.includes("application/json") &&
      !accept.includes("text/event-stream")
    ) {
      const sessionId = resolveOrAssignSessionId(req, viewerEmail);
      sendJsonResponse(
        res,
        200,
        {
          name: "liftoff",
          version: "0.2.0",
          transport: "streamable-http",
          protocolVersion: STREAMABLE_MCP_PROTOCOL_VERSION,
          agent: config.slug,
          endpoint: "/mcp",
          oauthProtectedResource: "/.well-known/oauth-protected-resource",
        },
        {
          ...corsHeaders,
          "Mcp-Session-Id": sessionId,
        },
      );
      return;
    }

    sendJsonResponse(
      res,
      405,
      {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32600,
          message:
            "Method Not Allowed: standalone GET /mcp SSE push stream is not offered on stateless request-response servers; use POST /mcp.",
        },
      },
      {
        ...corsHeaders,
        Allow: "POST, DELETE",
      },
    );
    return;
  }

  // 5. POST /mcp -> manage Mcp-Session-Id, dispatch single/batch JSON-RPC
  if (method === "POST") {
    const sessionId = resolveOrAssignSessionId(req, viewerEmail);
    const sessionHeaders: Record<string, string> = {
      ...corsHeaders,
      "Mcp-Session-Id": sessionId,
    };

    let bodyText: string;
    try {
      bodyText =
        opts.rawBody !== undefined
          ? opts.rawBody
          : await readRawRequestBody(req);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendJsonResponse(
        res,
        413,
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: scrubSecrets(msg) },
        },
        sessionHeaders,
      );
      return;
    }

    let parsedPayload: unknown;
    try {
      parsedPayload = JSON.parse(bodyText);
    } catch {
      sendJsonResponse(
        res,
        400,
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error: invalid JSON body." },
        },
        sessionHeaders,
      );
      return;
    }

    if (Array.isArray(parsedPayload)) {
      if (parsedPayload.length === 0) {
        sendJsonResponse(
          res,
          400,
          {
            jsonrpc: "2.0",
            id: null,
            error: {
              code: -32600,
              message: "Invalid Request: empty JSON-RPC batch.",
            },
          },
          sessionHeaders,
        );
        return;
      }
      if (parsedPayload.length > MAX_JSONRPC_BATCH_SIZE) {
        sendJsonResponse(
          res,
          400,
          {
            jsonrpc: "2.0",
            id: null,
            error: {
              code: -32600,
              message: `Invalid Request: JSON-RPC batch exceeds maximum of ${MAX_JSONRPC_BATCH_SIZE} messages.`,
            },
          },
          sessionHeaders,
        );
        return;
      }
    }

    const effectiveCtx: McpServerContext = {
      ...(opts.mcpCtx ?? { cwd: config.repoDir }),
      transport: opts.mcpCtx?.transport ?? "http",
      viewer: effectiveViewer,
    };

    const isBatch = Array.isArray(parsedPayload);
    const incomingMessages: unknown[] = Array.isArray(parsedPayload)
      ? (parsedPayload as unknown[])
      : [parsedPayload];
    const responses: JsonRpcResponse[] = [];

    for (const item of incomingMessages) {
      if (!isValidJsonRpcRequestObject(item)) {
        const rawId =
          item && typeof item === "object" && "id" in item
            ? ((item as { id?: string | number | null }).id ?? null)
            : null;
        responses.push({
          jsonrpc: "2.0",
          id: rawId,
          error: {
            code: -32600,
            message: "Invalid Request: expected JSON-RPC 2.0 request object.",
          },
        });
        continue;
      }

      const rpcResp = await handleMcpJsonRpcMessage(item, effectiveCtx);
      if (rpcResp !== null) {
        responses.push(rpcResp);
      }
    }

    // Notifications-only request produces HTTP 202 Accepted with empty body
    if (responses.length === 0) {
      res.writeHead(202, {
        ...buildHardenedSecurityHeaders(),
        ...sessionHeaders,
      });
      res.end();
      return;
    }

    const accept = (getHeaderCaseInsensitive(req, "accept") ?? "").toLowerCase();
    const prefersSseOnly =
      accept.includes("text/event-stream") &&
      !accept.includes("application/json");

    if (prefersSseOnly) {
      res.writeHead(200, {
        ...buildHardenedSecurityHeaders(),
        ...sessionHeaders,
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      });
      for (const rpcResp of responses) {
        res.write(`event: message\ndata: ${JSON.stringify(rpcResp)}\n\n`);
      }
      res.end();
      return;
    }

    const responseBody = isBatch ? responses : responses[0];
    sendJsonResponse(res, 200, responseBody, sessionHeaders);
    return;
  }

  sendJsonResponse(
    res,
    405,
    {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: `Method ${method} not allowed on /mcp.` },
    },
    {
      ...corsHeaders,
      Allow: "GET, POST, DELETE, OPTIONS",
    },
  );
}

/**
 * Builds an OpenAPI 3.1.0 Action Schema (`GET /openapi.json`) so Custom GPTs
 * (ChatGPT Actions), Microsoft Copilot Studio, Gemini Extensions, Relevance AI,
 * and any online AI platform that accepts OpenAPI/REST can connect to the shared
 * LiftOff Team Brain, ROI ledger, and human-approved /actions queue.
 */
export function buildOnlineAiOpenApiSpec(
  baseUrl: string,
  agentName = "LiftOff Team Brain",
): Record<string, unknown> {
  const cleanBase = (baseUrl.trim() || "http://127.0.0.1:8080").replace(/\/+$/, "");
  return {
    openapi: "3.1.0",
    info: {
      title: `${agentName} Online AI & Custom GPT Action API`,
      version: "1.0.0",
      description:
        "Shared persistent Team Brain, delta-cached run status, and human-approved action queue for claude.ai, ChatGPT Custom GPTs, Gemini, Copilot, and online AI assistants.",
    },
    servers: [{ url: cleanBase }],
    components: {
      securitySchemes: {
        BearerAuth: {
          type: "http",
          scheme: "bearer",
          description: "Bearer UI_AUTH_TOKEN or IAP/Access identity header.",
        },
      },
    },
    security: [{ BearerAuth: [] }],
    paths: {
      "/api/brain": {
        get: {
          operationId: "queryTeamBrain",
          summary: "Search shared Team Brain canon playbooks, live client facts, and verdicts",
          parameters: [
            { name: "q", in: "query", required: false, schema: { type: "string" } },
            { name: "entity", in: "query", required: false, schema: { type: "string" } },
          ],
          responses: {
            "200": { description: "Ranked CANON, LIVE, and INFERENCE records." },
          },
        },
        post: {
          operationId: "recordTeamBrainFact",
          summary: "Record a verified LIVE/INFERENCE atomic fact or team verdict",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    entityId: { type: "string" },
                    provenance: { type: "string", enum: ["LIVE", "INFERENCE", "CANON"] },
                    claim: { type: "string" },
                    verdict: { type: "string" },
                    title: { type: "string" },
                  },
                  required: ["entityId"],
                },
              },
            },
          },
          responses: {
            "200": { description: "Fact or verdict saved to shared Team Brain." },
          },
        },
      },
      "/api/status": {
        get: {
          operationId: "getAgentStatus",
          summary: "Get latest run status, delta cache metrics, and urgent item counts",
          responses: { "200": { description: "Current cloud agent status." } },
        },
      },
      "/api/roi": {
        get: {
          operationId: "getWeeklyRoiLedger",
          summary: "Get factual weekly ROI, prompt cache savings, and signal acceptance rate",
          parameters: [{ name: "days", in: "query", required: false, schema: { type: "integer" } }],
          responses: { "200": { description: "Weekly ROI ledger." } },
        },
      },
      "/api/autopilot": {
        get: {
          operationId: "getBrowserLaunchAndOnlineAiLinks",
          summary: "Get 1-click Cloud Shell launch URLs, /mcp endpoint, and /openapi.json link",
          responses: { "200": { description: "Zero-terminal launch and online AI connection metadata." } },
        },
      },
    },
  };
}
