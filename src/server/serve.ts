import { confirmOffboard, previewOffboard } from "../onboarding/offboard.ts";
import { explainLatest } from "./silent-trial.ts";
import type { Review } from "./offboard.ts";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { decidePatch } from "../agent/code-task.ts";
import { configureRecovery } from "../onboarding/recovery.ts";
import { readOperations } from "./operations.ts";
import { renderOperations } from "./operations-view.ts";
import { decideAndExecuteStagedAction } from "../agent/action-queue.ts";
import { undoExecutedAction } from "../agent/action-undo-verify.ts";
import {
  configureBotBridge,
  evaluateTeamActionRbac,
  handleBotBridgeHttpRequest,
  normalizeBotBridgeProvider,
  verifyBotBridgeHttpRequest,
} from "../agent/bot-bridges.ts";
import {
  executeInboundReply,
  extractInboundReplyEnvelope,
  parseNaturalReplyIntent,
} from "../agent/reply-router.ts";
import { evaluateTierZeroWakeupFilter } from "../agent/event-wakeup.ts";
import {
  computeWeeklyRoiLedger,
  formatWeeklyRoiDigestMarkdown,
} from "../agent/roi-ledger.ts";
import {
  auditKnowledgeRepoForTeamBrain,
  ensureTeamBrainSchema,
  queryTeamBrain,
  recordAtomicFact,
  recordBrainVerdict,
  upsertBrainEntity,
} from "../agent/team-brain.ts";
import {
  buildOAuthProtectedResourceMetadata,
  buildOnlineAiOpenApiSpec,
  handleStreamableHttpMcpRequest,
} from "../mcp/streamable-http.ts";
import { buildZeroTerminalLaunchBundle } from "../onboarding/browser-launch.ts";
import {
  addConnectorPreset,
  enableMcpPreset,
  loadConnectorsConfig,
  saveConnectorsConfig,
} from "../agent/connectors.ts";
import { loadContinuationCheckpoint } from "../agent/continuation.ts";
import { runWatchdogHealthCheck, type WatchdogStatusReport } from "../agent/watchdog.ts";
import { readDeliveryReport } from "../agent/delivery.ts";
import {
  loadPeersConfig,
  removePeerAgent,
  resolveMeshSecret,
  upsertPeerAgent,
  verifyMeshRequest,
} from "../agent/peer-mesh.ts";
import {
  addTeamRole,
  loadTeamSpec,
  removeTeamRole,
  type RoleCliSetting,
  setTeamRolePaused,
} from "../agent/team.ts";
import {
  isValidTrustDialStage,
  isValidTrustReviewVerdict,
  loadSharedTrustDialState,
  setSharedTrustDialStage,
  recordTrustItemReview,
  setTrustDialStage,
} from "../agent/trust-dial.ts";
import {
  formatAccountTarget,
  parseAccountCandidateTarget,
  rotateToNextFallbackAccount,
  saveFailoverChainSettings,
} from "../cli-runner/accounts.ts";
import { ProcessSubscriptionCliExecutor } from "../cli-runner/executor.ts";
import {
  type AgentConfig,
  type CliProvider,
  loadConfig,
  parseEnvFileContent,
  type QuotaExhaustionPolicy,
} from "../config.ts";
import { installLiftoffMcpToLocalClients } from "../mcp/install.ts";
import { syncLocalMcpsToWorkspace } from "../mcp/sync-local.ts";
import { runGuidedSetupAction } from "../onboarding/auto-setup.ts";
import { CURATED_BLUEPRINTS } from "../onboarding/blueprints.ts";
import {
  listReauthLinks,
  type ReauthLinkRecord,
  renderReauthPortalHtml,
  verifyAndConsumeReauthLink,
  verifyPendingReauthLink,
} from "../onboarding/reauth-links.ts";
import {
  buildOAuthAuthorizationUrl,
  completeOAuthCallbackExchange,
  normalizeOAuthProvider,
  saveDeveloperTokenFallback,
} from "../onboarding/oauth-connect.ts";
import {
  applyStarterRecipe,
  runPracticePreview,
  STARTER_RECIPES,
} from "../onboarding/recipes.ts";
import { applySpreadsheetRecipe } from "../onboarding/guided-table.ts";
import {
  listMissingConnectorRequests,
  recommendAgentArchitecture,
  recordMissingConnectorRequest,
} from "../onboarding/recommender.ts";
import {
  runOnboardingPreflight,
  saveWizardSettings,
  shareCloudUiAccess,
} from "../onboarding/cloud-ops.ts";
import { estimateAgentInfraCost, estimateFleetInfraCost } from "../onboarding/cost.ts";
import {
  addFleetAgent,
  discoverFleetDirectories,
  listFleetAgents,
  removeFleetAgent,
  setAgentPausedState,
} from "../onboarding/fleet.ts";
import { replicateArtifactToCloudAgent } from "../onboarding/artifact-replicator.ts";
import { importLocalAgentFolder } from "../onboarding/importer.ts";
import { scrubJsonValue, scrubSecrets } from "../security/redact.ts";
import {
  getDraftStagingTwinByActionOrId,
  listDraftStagingTwins,
  renderStagingTwinVisualPreviewHtml,
} from "../security/draft-staging.ts";
import { loadOrgGuardrailLedger } from "../security/team-guardrails.ts";
import { inspectPqcCapabilities } from "../security/pqc.ts";
import { loadUnlockedVaultSecrets } from "../security/vault.ts";
import {
  getInstalledLiftoffVersion,
  readCachedUpdateAdvisory,
} from "../onboarding/update-checker.ts";
import {
  appendInboundWebhookEvent,
  sanitizeWebhookSourceId,
  verifyInboundWebhookSignature,
} from "../security/webhook-verify.ts";
import {
  AgentDatabase,
  type AgentItemRecord,
  type AnnotationRecord,
  openReadOnlySqlite,
  type PipelineStatus,
  type PipelineTriggerRequest,
  type StagedActionRecord,
} from "../storage/db.ts";
import {
  AuthFailureRateLimiter,
  buildHardenedSecurityHeaders,
} from "../security/defense-layers.ts";
import { createStorageAdapter, LocalStorageAdapter, STORAGE_KEYS, type StorageAdapter } from "../storage/index.ts";
import { recordControl } from "../security/control-evidence.ts";
import { renderHostedArtifactPage } from "./artifact-host.ts";
import {
  authenticateRequest,
  isLoopbackRemoteAddress,
  type TeamMemberRole,
} from "./auth.ts";
import {
  CLIENT_SHARE_LINKS_STATE_KEY,
  type ClientShareLinkRecord,
  filterItemsForClientScope,
  issueClientShareLink,
  listClientShareLinks,
  renderClientScopedShareHtml,
  revokeClientShareLink,
  verifyClientShareToken,
} from "./client-share.ts";
import {
  deleteArtifactKvEntry,
  getArtifactKvEntry,
  listArtifactKvKeys,
  loadSharedArtifactState,
  loadSharedPlaybook,
  loadTeamMultiplayerState,
  recordTeamActivity,
  remixSharedViewWithAi,
  removeTeamMember,
  resetToStandardDashboardView,
  resolveActiveCustomArtifact,
  resolveViewerWithMultiplayerRole,
  restoreSharedArtifactVersion,
  restoreSharedPlaybookVersion,
  saveSharedArtifactVersion,
  saveSharedPlaybookVersion,
  setArtifactKvEntry,
  SHARED_VIEW_PRESETS,
  upsertTeamMember,
} from "./multiplayer.ts";
import { renderSetupWizardPage } from "./setup-wizard.ts";
import { previewSchedule, reviewRunAccess, savedScheduleWarning } from "../onboarding/run-review.ts";
import { LocalChecks } from "../onboarding/local-checks.ts";
import { listUnresolvedDeliveries, resolveDelivery } from "../agent/delivery.ts";
import { retryNotification } from "../agent/connectors.ts";
import { handleSheetsSetup } from "./sheets-setup.ts";
import { connectAccount } from "./business-setup.ts";
import { renderCheckCenter } from "./check-center.ts";
import {
  formatItemsCsv,
  renderActionQueuePage,
  renderAgentsAndCostPage,
  renderItemDetailPage,
  renderItemsExplorerPage,
  renderMemoryPage,
  renderOverviewPage,
  renderTeamMultiplayerPage,
} from "./views.ts";

const CACHE_TTL_MS = 60_000;
const MAX_POST_BYTES = 64 * 1024;
const MAX_LARGE_POST_BYTES = 1_048_576; // 1 MB for signed webhooks, MCP JSON-RPC, and Artifact imports

class RequestPayloadTooLargeError extends Error {
  constructor(limitBytes: number) {
    super(`Request body exceeded ${Math.round(limitBytes / 1024)} KB limit`);
    this.name = "RequestPayloadTooLargeError";
  }
}

function readRequestBody(req: http.IncomingMessage, maxBytes = MAX_POST_BYTES): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > maxBytes) {
        reject(new RequestPayloadTooLargeError(maxBytes));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function isLoopbackHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const trimmed = hostHeader.trim().toLowerCase();
  let bareHost = trimmed;
  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]");
    if (closeIdx < 0) return false;
    bareHost = trimmed.slice(1, closeIdx);
  } else {
    const colonIdx = trimmed.indexOf(":");
    bareHost = colonIdx >= 0 ? trimmed.slice(0, colonIdx) : trimmed;
  }
  return (
    bareHost === "localhost" ||
    bareHost === "127.0.0.1" ||
    bareHost === "::1" ||
    bareHost.startsWith("127.")
  );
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

function extractClientIp(req: http.IncomingMessage, config: AgentConfig): string {
  if (isTrustProxyHeadersEnabled(config)) {
    const xff = req.headers["x-forwarded-for"];
    const first = (Array.isArray(xff) ? xff[0] : xff)?.split(",")[0]?.trim();
    if (first) {
      return first;
    }
  }
  return req.socket?.remoteAddress ?? "unknown";
}

function getHeaderTrimmed(headers: http.IncomingHttpHeaders, name: string): string {
  const lower = name.toLowerCase();
  const direct = headers[lower];
  if (direct !== undefined) {
    return (Array.isArray(direct) ? (direct[0] ?? "") : direct).trim();
  }
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower && v !== undefined) {
      return (Array.isArray(v) ? (v[0] ?? "") : v).trim();
    }
  }
  return "";
}

function hasCandidateWebhookAuthHeader(headers: http.IncomingHttpHeaders): boolean {
  const sigHeaderNames = [
    "x-liftoff-signature",
    "x-slack-signature",
    "stripe-signature",
    "x-hub-signature-256",
    "x-webhook-signature",
    "x-clay-signature",
    "x-webhook-secret",
    "x-clay-webhook-secret",
  ];
  for (const h of sigHeaderNames) {
    if (getHeaderTrimmed(headers, h)) {
      return true;
    }
  }
  const auth = getHeaderTrimmed(headers, "authorization").toLowerCase();
  return auth.startsWith("hmac ") || auth.startsWith("bearer ");
}

function hasCandidateMeshAuthHeaders(headers: http.IncomingHttpHeaders): boolean {
  const ts = getHeaderTrimmed(headers, "x-liftoff-mesh-timestamp");
  const sig = getHeaderTrimmed(headers, "x-liftoff-mesh-signature");
  return Boolean(ts) && sig.startsWith("sha256=");
}

function sweepOrphanedServeDbFiles(slug: string): void {
  const tmpDir = os.tmpdir();
  const prefix = `agent-serve-${slug}-`;
  let entries: string[];
  try {
    entries = fs.readdirSync(tmpDir);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.startsWith(prefix)) continue;
    const rest = entry.slice(prefix.length);
    const pidMatch = /^(\d+)\.db(?:-wal|-shm|\.tmp\..*)?$/.exec(rest);
    if (!pidMatch) continue;
    const pid = Number.parseInt(pidMatch[1]!, 10);
    if (!Number.isFinite(pid) || pid <= 0 || pid === process.pid) continue;
    let isDeadPid = false;
    try {
      process.kill(pid, 0);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ESRCH") {
        isDeadPid = true;
      }
    }
    if (isDeadPid) {
      try {
        fs.rmSync(path.join(tmpDir, entry), { force: true });
      } catch {
        // Best-effort orphaned temp DB cleanup
      }
    }
  }
}

/**
 * Protects browser-reachable POST/DELETE routes against cross-site form/fetch CSRF
 * and null-origin sandboxed `<iframe sandbox="allow-scripts">` privilege escalation,
 * while permitting non-browser CLI/API clients that omit `Origin` and `Sec-Fetch-Site`.
 */
function isSafeBrowserMutationRequest(
  req: http.IncomingMessage,
  corsOrigin?: string,
  trustProxyHeaders = false,
): boolean {
  const secFetchSiteRaw = req.headers["sec-fetch-site"];
  const secFetchSite = (
    Array.isArray(secFetchSiteRaw) ? secFetchSiteRaw[0] : secFetchSiteRaw
  )
    ?.trim()
    .toLowerCase();
  if (secFetchSite === "cross-site") {
    return false;
  }

  const originRaw = req.headers.origin;
  const origin = (Array.isArray(originRaw) ? originRaw[0] : originRaw)?.trim();
  if (!origin) {
    return true;
  }
  if (origin.toLowerCase() === "null") {
    return false;
  }
  if (corsOrigin && (origin === corsOrigin || corsOrigin === "*")) {
    return true;
  }
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const trustProxy =
      trustProxyHeaders ||
      ["1", "true", "yes", "on"].includes(
        (process.env.UI_TRUST_PROXY_HEADERS ?? "").trim().toLowerCase(),
      );
    const forwardedHost =
      trustProxy && typeof req.headers["x-forwarded-host"] === "string"
        ? req.headers["x-forwarded-host"].split(",")[0]?.trim().toLowerCase()
        : undefined;
    const expectedHost = forwardedHost || (req.headers.host ?? "").trim().toLowerCase();
    return Boolean(expectedHost) && originHost === expectedHost;
  } catch {
    return false;
  }
}

function sendHtml(
  res: http.ServerResponse,
  status: number,
  html: string,
  allowFraming = false,
  referrerPolicy?: string,
): void {
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    ...buildHardenedSecurityHeaders({ allowFraming, referrerPolicy }),
  });
  res.end(html);
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  payload: unknown,
  corsOrigin?: string,
): void {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...buildHardenedSecurityHeaders(),
  };
  if (corsOrigin) {
    headers["Access-Control-Allow-Origin"] = corsOrigin;
    headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type";
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(payload, null, 2));
}

function redirect(res: http.ServerResponse, location: string): void {
  res.writeHead(303, { Location: location });
  res.end();
}

function resolveWebhookEnvSecret(
  repoDir: string,
  candidateKeys: readonly (string | undefined)[],
): string {
  let vaultSecrets: Record<string, string> | undefined;
  let fileSecrets: Record<string, string> | undefined;
  let fileDotEnv: Record<string, string> | undefined;

  const getVaultSecrets = (): Record<string, string> => {
    if (vaultSecrets === undefined) {
      vaultSecrets = loadUnlockedVaultSecrets(repoDir);
    }
    return vaultSecrets;
  };

  const getFileSecrets = (): Record<string, string> => {
    if (fileSecrets === undefined) {
      const secretsPath = path.join(repoDir, ".secrets.env");
      fileSecrets = fs.existsSync(secretsPath)
        ? parseEnvFileContent(fs.readFileSync(secretsPath, "utf8"))
        : {};
    }
    return fileSecrets;
  };

  const getFileDotEnv = (): Record<string, string> => {
    if (fileDotEnv === undefined) {
      const dotEnvPath = path.join(repoDir, ".env");
      fileDotEnv = fs.existsSync(dotEnvPath)
        ? parseEnvFileContent(fs.readFileSync(dotEnvPath, "utf8"))
        : {};
    }
    return fileDotEnv;
  };

  for (const key of candidateKeys) {
    if (!key) continue;
    const fromEnv = (process.env[key] ?? "").trim();
    if (fromEnv) return fromEnv;
    const fromVault = (getVaultSecrets()[key] ?? "").trim();
    if (fromVault) return fromVault;
    const fromSecrets = (getFileSecrets()[key] ?? "").trim();
    if (fromSecrets) return fromSecrets;
    const fromDotEnv = (getFileDotEnv()[key] ?? "").trim();
    if (fromDotEnv) return fromDotEnv;
  }
  return "";
}

export interface RunningServer {
  server: http.Server;
  port: number;
  close: () => Promise<void>;
}

/**
 * Starts the stateless portable UI & JSON API server (`agent-starter serve`).
 * Can run on GCP Cloud Run (behind IAP), Fly.io, Render, Railway, Docker, or localhost,
 * or act solely as a JSON API backend for an external Vercel/Cloudflare frontend.
 */
export async function startUiServer(opts: {
  config: AgentConfig;
  storage?: StorageAdapter;
  port?: number;
  host?: string;
  enableLocalSetupWizard?: boolean;
  daemonSchedule?: () => { calendar: string; live: { paused: boolean } };
}): Promise<RunningServer> {
  const { config, enableLocalSetupWizard = false } = opts;
  let review: Review | undefined;
  let trialResult: { key: string; text: string } | undefined;
  let explaining = false;
  const localChecks = enableLocalSetupWizard ? new LocalChecks(config.repoDir) : undefined;
  const storage = opts.storage ?? createStorageAdapter(config);
  const listenPort = opts.port ?? config.ui.port;
  const listenHost = opts.host ?? "0.0.0.0";
  let lastSignIn: string | undefined;
  const corsOrigin = process.env.UI_CORS_ORIGIN?.trim();

  const localAgentDbPath = path.join(config.dataDir, "agent.db");
  const isEphemeralServeDb = storage.kind !== "none";
  if (isEphemeralServeDb) {
    sweepOrphanedServeDbFiles(config.slug);
  }
  const serveDbPath = isEphemeralServeDb
    ? path.join(os.tmpdir(), `agent-serve-${config.slug}-${process.pid}.db`)
    : localAgentDbPath;

  const removeServeWalSidecars = (): void => {
    for (const suffix of ["-wal", "-shm"]) {
      try {
        fs.rmSync(`${serveDbPath}${suffix}`, { force: true });
      } catch {
        // Ignore missing or locked sidecar cleanup error
      }
    }
  };

  const overlayRemoteReauthRecordIfPresent = async (
    sessionId: string,
    dbPathTarget: string,
  ): Promise<void> => {
    if (storage.kind === "none" || !sessionId) return;
    try {
      const remoteObj = await storage.getObject(
        `reauth/sessions/${encodeURIComponent(sessionId)}.json`,
      );
      if (!remoteObj) return;
      const remoteRec = JSON.parse(remoteObj.data.toString("utf8")) as ReauthLinkRecord;
      if (!remoteRec.sessionId) return;
      fs.mkdirSync(path.dirname(dbPathTarget), { recursive: true });
      const db = new AgentDatabase(dbPathTarget);
      try {
        const existing = db.getState<ReauthLinkRecord[]>("reauth_links_v1") ?? [];
        const list = Array.isArray(existing) ? [...existing] : [];
        const idx = list.findIndex((r) => r.sessionId === remoteRec.sessionId);
        if (idx >= 0) {
          if (remoteRec.status === "completed" || list[idx]!.status !== "completed") {
            list[idx] = remoteRec;
          }
        } else {
          list.unshift(remoteRec);
        }
        db.setState("reauth_links_v1", list.slice(0, 200));
      } finally {
        db.close();
      }
    } catch {
      // Non-fatal if remote reauth sidecar is absent
    }
  };

  const resolveReauthDbPath = async (sessionId: string): Promise<string> => {
    if (fs.existsSync(localAgentDbPath)) {
      await overlayRemoteReauthRecordIfPresent(sessionId, localAgentDbPath);
      const localRecords = listReauthLinks(localAgentDbPath);
      if (localRecords.some((r) => r.sessionId === sessionId)) {
        return localAgentDbPath;
      }
    }
    const hasSynced = await ensureSyncedDb(true);
    if (hasSynced && fs.existsSync(serveDbPath)) {
      await overlayRemoteReauthRecordIfPresent(sessionId, serveDbPath);
      const syncedRecords = listReauthLinks(serveDbPath);
      if (syncedRecords.some((r) => r.sessionId === sessionId)) {
        return serveDbPath;
      }
    }
    fs.mkdirSync(config.dataDir, { recursive: true });
    await overlayRemoteReauthRecordIfPresent(sessionId, localAgentDbPath);
    return localAgentDbPath;
  };

  let cachedVersion = "";
  let lastCheckedMs = 0;

  const ensureSyncedDb = async (forceRefresh: boolean): Promise<boolean> => {
    if (storage.kind === "none") {
      return fs.existsSync(serveDbPath);
    }
    const now = Date.now();
    if (!forceRefresh && fs.existsSync(serveDbPath) && now - lastCheckedMs < CACHE_TTL_MS) {
      return true;
    }
    lastCheckedMs = now;
    const meta = await storage.statObject(STORAGE_KEYS.db);
    if (!meta) {
      // Fallback to local agent.db if running locally before first bucket publish
      const localDb = path.join(config.dataDir, "agent.db");
      if (fs.existsSync(localDb)) {
        const tmp = `${serveDbPath}.tmp.${process.pid}.${Date.now()}`;
        try {
          const srcDb = new AgentDatabase(localDb, { readOnly: true });
          try {
            srcDb.compactSnapshot(tmp);
          } finally {
            srcDb.close();
          }
          removeServeWalSidecars();
          fs.renameSync(tmp, serveDbPath);
        } catch {
          fs.rmSync(tmp, { force: true });
          removeServeWalSidecars();
          fs.copyFileSync(localDb, serveDbPath);
        }
        return true;
      }
      return fs.existsSync(serveDbPath);
    }

    if (!fs.existsSync(serveDbPath) || meta.version !== cachedVersion) {
      const obj = await storage.getObject(STORAGE_KEYS.db);
      if (obj) {
        fs.mkdirSync(path.dirname(serveDbPath), { recursive: true });
        const tmp = `${serveDbPath}.tmp.${process.pid}.${Date.now()}`;
        fs.writeFileSync(tmp, obj.data);
        removeServeWalSidecars();
        fs.renameSync(tmp, serveDbPath);
        cachedVersion = obj.meta.version;
      }
    }
    return fs.existsSync(serveDbPath);
  };

  const readPipelineStatus = async (): Promise<PipelineStatus | null> => {
    try {
      const statusStorage = storage.kind === "none" ? new LocalStorageAdapter(config.dataDir) : storage;
      const obj = await statusStorage.getObject(STORAGE_KEYS.pipelineStatus);
      if (!obj) return null;
      const status = JSON.parse(obj.data.toString("utf8")) as PipelineStatus;
      if (status.runId && (!status.delivery || status.delivery.failed || status.delivery.unknown)) {
        try {
          const delivery = await readDeliveryReport(config, status.runId, statusStorage);
          if (delivery) {
            status.delivery = delivery;
            if (status.state === "completed") status.stage = `Analysis complete. ${delivery.summary}`;
          }
        } catch {
          status.stage += " Notification history unavailable. Verify receipt before retrying.";
        }
      }
      return status;
    } catch {
      return null;
    }
  };

  const authRateLimiter = new AuthFailureRateLimiter({ maxFailures: 12, windowMs: 60_000 });
  const MAX_PENDING_REAUTH_OAUTH_STATES = 1_000;
  const pendingReauthOAuthStates = new Map<
    string,
    { sessionId: string; nonce: string; sig: string; expiresAtMs: number }
  >();

  const sweepPendingReauthOAuthStates = (nowMs = Date.now()): void => {
    for (const [key, entry] of pendingReauthOAuthStates.entries()) {
      if (nowMs > entry.expiresAtMs) {
        pendingReauthOAuthStates.delete(key);
      }
    }
  };

  const syncConsumedReauthSessionToStorage = async (
    sessionId: string,
    dbPathUsed: string,
  ): Promise<void> => {
    if (storage.kind === "none") return;
    try {
      const updated = listReauthLinks(dbPathUsed).find((r) => r.sessionId === sessionId);
      if (updated) {
        await storage.putObject(
          `reauth/sessions/${encodeURIComponent(sessionId)}.json`,
          JSON.stringify(updated, null, 2),
          { contentType: "application/json" },
        );
      }
    } catch {
      // Non-fatal if storage object write is unavailable
    }
  };

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
      const pathname = reqUrl.pathname;

      if (req.method === "OPTIONS" && corsOrigin && pathname !== "/mcp") {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": corsOrigin,
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Authorization, Content-Type",
          ...buildHardenedSecurityHeaders(),
        });
        res.end();
        return;
      }

      // Unauthenticated container liveness & readiness probes
      if (req.method === "GET" && pathname === "/livez") {
        sendJson(res, 200, { ok: true, status: "live", slug: config.slug });
        return;
      }

      if (req.method === "GET" && pathname === "/healthz") {
        sendJson(res, 200, { ok: true, status: "ok", slug: config.slug, storage: storage.kind });
        return;
      }

      if (req.method === "GET" && pathname === "/readyz") {
        const candidateDb = fs.existsSync(localAgentDbPath)
          ? localAgentDbPath
          : fs.existsSync(serveDbPath)
            ? serveDbPath
            : null;
        if (candidateDb) {
          try {
            const probeDb = openReadOnlySqlite(candidateDb);
            try {
              probeDb
                .prepare("SELECT count(*) AS table_count FROM sqlite_master WHERE type = 'table'")
                .get();
            } finally {
              probeDb.close();
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            sendJson(res, 503, {
              ok: false,
              status: "not_ready",
              slug: config.slug,
              storage: storage.kind,
              dbReadable: false,
              error: scrubSecrets(msg),
            });
            return;
          }
        }
        sendJson(res, 200, {
          ok: true,
          status: "ready",
          slug: config.slug,
          storage: storage.kind,
          dbPresent: Boolean(candidateDb),
          dbReadable: true,
        });
        return;
      }

      const trustProxyHeaders = isTrustProxyHeadersEnabled(config);
      const clientIp = extractClientIp(req, config);
      if (authRateLimiter.isBlocked(clientIp)) {
        const rateStatus = authRateLimiter.isRateLimited(clientIp);
        res.writeHead(429, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "Retry-After": String(rateStatus.retryAfterSecs || 1),
          ...buildHardenedSecurityHeaders(),
        });
        res.end(
          JSON.stringify({
            error: "Too many failed authentication attempts. Please retry shortly.",
            retryAfterSeconds: rateStatus.retryAfterSecs || 1,
          }),
        );
        return;
      }

      // 1-Tap HMAC-Signed Session Reauthentication Portal & Single-Use Completion Endpoint
      if (req.method === "GET" && pathname.startsWith("/reauth/")) {
        const rawSeg = pathname.slice("/reauth/".length).replace(/\/+$/, "");
        if (rawSeg && !rawSeg.includes("/")) {
          const sessionId = decodeURIComponent(rawSeg);
          const targetDbPath = await resolveReauthDbPath(sessionId);
          const matched = listReauthLinks(targetDbPath).find((r) => r.sessionId === sessionId);
          const nonce = (reqUrl.searchParams.get("nonce") ?? "").trim();
          const sig = (reqUrl.searchParams.get("sig") ?? "").trim();
          const html = renderReauthPortalHtml({
            sessionId,
            provider: matched?.provider ?? reqUrl.searchParams.get("provider") ?? config.cli,
            accountProfile: matched?.accountProfile ?? config.accountProfile,
            expiresAt:
              matched?.expiresAt ?? new Date(Date.now() + 15 * 60_000).toISOString(),
            nonce,
            sig,
          });
          sendHtml(res, 200, html, false, "no-referrer");
          return;
        }
      }

      const cleanPathname = pathname.replace(/\/+$/, "");
      let reauthSessionId: string | undefined;
      if (req.method === "POST") {
        if (cleanPathname.startsWith("/api/reauth/") && cleanPathname.endsWith("/complete")) {
          const inner = cleanPathname.slice("/api/reauth/".length, -"/complete".length);
          if (inner && !inner.includes("/")) {
            reauthSessionId = decodeURIComponent(inner);
          }
        } else if (cleanPathname.startsWith("/reauth/")) {
          const inner = cleanPathname.slice("/reauth/".length);
          if (inner && !inner.includes("/")) {
            reauthSessionId = decodeURIComponent(inner);
          }
        }
      }
      if (reauthSessionId) {
        const sessionId = reauthSessionId;
        const rawBody = await readRequestBody(req);
        const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
        const bodyFields: Record<string, unknown> = {};
        if (contentType.includes("application/x-www-form-urlencoded")) {
          const params = new URLSearchParams(rawBody);
          params.forEach((v, k) => {
            bodyFields[k] = v;
          });
        } else if (rawBody.trim()) {
          try {
            const parsed = JSON.parse(rawBody) as unknown;
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              Object.assign(bodyFields, parsed as Record<string, unknown>);
            }
          } catch {
            sendJson(
              res,
              400,
              { ok: false, status: "invalid", message: "Invalid JSON request body." },
              corsOrigin,
            );
            return;
          }
        }

        const nonce = String(bodyFields.nonce ?? reqUrl.searchParams.get("nonce") ?? "").trim();
        const sig = String(bodyFields.sig ?? reqUrl.searchParams.get("sig") ?? "").trim();
        const refreshedCredential =
          typeof bodyFields.refreshedCredential === "string"
            ? bodyFields.refreshedCredential
            : typeof bodyFields.credential === "string"
              ? bodyFields.credential
              : typeof bodyFields.token === "string"
                ? bodyFields.token
                : undefined;
        const envVarName =
          typeof bodyFields.envVarName === "string" ? bodyFields.envVarName : undefined;
        const actor = typeof bodyFields.actor === "string" ? bodyFields.actor : undefined;

        const targetDbPath = await resolveReauthDbPath(sessionId);
        let verification: ReturnType<typeof verifyAndConsumeReauthLink>;
        try {
          verification = verifyAndConsumeReauthLink({
            dbPath: targetDbPath,
            sessionId,
            nonce,
            sig,
            refreshedCredential,
            envVarName,
            actor,
          });
        } catch (err) {
          const msg = scrubSecrets(err instanceof Error ? err.message : String(err));
          sendJson(
            res,
            400,
            { ok: false, status: "invalid", message: msg, error: msg },
            corsOrigin,
          );
          return;
        }
        if (verification.ok) {
          authRateLimiter.clear(clientIp);
          await syncConsumedReauthSessionToStorage(sessionId, targetDbPath);
          lastCheckedMs = 0;
        } else if (verification.status === "invalid") {
          authRateLimiter.recordFailure(clientIp);
        }
        const statusCode = verification.ok
          ? 200
          : verification.status === "replayed"
            ? 409
            : verification.status === "expired"
              ? 410
              : 401;
        sendJson(res, statusCode, verification, corsOrigin);
        return;
      }

      // 1-Tap Reauthentication Browser OAuth Bridge (/oauth/start & /oauth/callback)
      if (req.method === "GET" && pathname === "/oauth/start") {
        const sessionId = (reqUrl.searchParams.get("reauthSessionId") ?? "").trim();
        const nonce = (reqUrl.searchParams.get("nonce") ?? "").trim();
        const sig = (reqUrl.searchParams.get("sig") ?? "").trim();
        const providerRaw = (reqUrl.searchParams.get("provider") ?? "slack").trim();
        const targetDbPath = await resolveReauthDbPath(sessionId);
        const pendingCheck = verifyPendingReauthLink({
          dbPath: targetDbPath,
          sessionId,
          nonce,
          sig,
        });
        if (!pendingCheck.ok) {
          if (pendingCheck.status === "invalid") {
            authRateLimiter.recordFailure(clientIp);
          }
          const code =
            pendingCheck.status === "replayed"
              ? 409
              : pendingCheck.status === "expired"
                ? 410
                : 401;
          sendJson(res, code, pendingCheck, corsOrigin);
          return;
        }
        try {
          const provider = normalizeOAuthProvider(providerRaw);
          const rawFwdProto =
            trustProxyHeaders && typeof req.headers["x-forwarded-proto"] === "string"
              ? req.headers["x-forwarded-proto"].split(",")[0]?.trim()
              : undefined;
          const reqProtoHdr =
            rawFwdProto === "https" || rawFwdProto === "http" ? rawFwdProto : "http";
          const reqHostHdr =
            (trustProxyHeaders && typeof req.headers["x-forwarded-host"] === "string"
              ? req.headers["x-forwarded-host"].split(",")[0]?.trim()
              : undefined) ||
            req.headers.host ||
            `127.0.0.1:${config.ui.port}`;
          const redirectUri = `${reqProtoHdr}://${reqHostHdr}/oauth/callback`;
          const built = buildOAuthAuthorizationUrl({
            repoDir: config.repoDir,
            provider,
            redirectUri,
          });
          sweepPendingReauthOAuthStates();
          while (pendingReauthOAuthStates.size >= MAX_PENDING_REAUTH_OAUTH_STATES) {
            const oldestKey = pendingReauthOAuthStates.keys().next().value;
            if (oldestKey === undefined) break;
            pendingReauthOAuthStates.delete(oldestKey);
          }
          pendingReauthOAuthStates.set(built.session.state, {
            sessionId,
            nonce,
            sig,
            expiresAtMs: Date.now() + 15 * 60_000,
          });
          redirect(res, built.authorizeUrl);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          sendJson(res, 400, { ok: false, error: scrubSecrets(msg) }, corsOrigin);
        }
        return;
      }

      if (req.method === "GET" && pathname === "/oauth/callback") {
        const code = (reqUrl.searchParams.get("code") ?? "").trim();
        const state = (reqUrl.searchParams.get("state") ?? "").trim();
        const errParam = reqUrl.searchParams.get("error");
        sweepPendingReauthOAuthStates();
        const tracked = state ? pendingReauthOAuthStates.get(state) : undefined;
        if (!tracked || Date.now() > tracked.expiresAtMs) {
          if (state) pendingReauthOAuthStates.delete(state);
          authRateLimiter.recordFailure(clientIp);
          sendJson(
            res,
            401,
            { ok: false, error: "Invalid or expired reauthentication OAuth state." },
            corsOrigin,
          );
          return;
        }
        authRateLimiter.clear(clientIp);
        pendingReauthOAuthStates.delete(state);
        if (errParam) {
          sendJson(
            res,
            400,
            { ok: false, error: `OAuth authorization denied: ${scrubSecrets(errParam)}` },
            corsOrigin,
          );
          return;
        }
        try {
          const completed = await completeOAuthCallbackExchange({
            repoDir: config.repoDir,
            state,
            code,
          });
          const targetDbPath = await resolveReauthDbPath(tracked.sessionId);
          const consumed = verifyAndConsumeReauthLink({
            dbPath: targetDbPath,
            sessionId: tracked.sessionId,
            nonce: tracked.nonce,
            sig: tracked.sig,
            actor: "oauth-callback",
          });
          if (consumed.ok) {
            await syncConsumedReauthSessionToStorage(tracked.sessionId, targetDbPath);
            lastCheckedMs = 0;
          }
          sendHtml(
            res,
            200,
            `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>Session Renewed</title></head><body style="font-family:system-ui,sans-serif;background:#0e0e0e;color:#f5f5f3;padding:40px;max-width:560px;margin:0 auto;"><h1>Login renewed</h1><p>${scrubSecrets(completed.plainEnglishMessage)}</p></body></html>`,
            false,
            "no-referrer",
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          sendJson(res, 400, { ok: false, error: scrubSecrets(msg) }, corsOrigin);
        }
        return;
      }

      // Cross-VM / Cross-Cloud Authenticated Peer Mesh Endpoints (DigitalOcean <-> GCP <-> Render <-> Railway <-> Fly)
      if (pathname === "/api/mesh/state" || pathname === "/api/mesh/dispatch") {
        const meshSecret = resolveMeshSecret();
        if (!meshSecret || !hasCandidateMeshAuthHeaders(req.headers)) {
          authRateLimiter.recordFailure(clientIp);
          sendJson(
            res,
            401,
            {
              error: "Mesh authentication failed",
              reason: !meshSecret
                ? "AGENT_MESH_SECRET is not configured on this instance."
                : "Missing X-Liftoff-Mesh-Timestamp or X-Liftoff-Mesh-Signature header.",
            },
            corsOrigin,
          );
          return;
        }
        const rawBody =
          req.method === "POST" ? await readRequestBody(req, MAX_LARGE_POST_BYTES) : "";
        const meshAuth = verifyMeshRequest({
          method: req.method ?? "GET",
          pathname,
          rawBody,
          headers: req.headers,
          secret: meshSecret,
        });
        if (!meshAuth.valid) {
          authRateLimiter.recordFailure(clientIp);
          sendJson(
            res,
            401,
            { error: "Mesh authentication failed", reason: meshAuth.reason },
            corsOrigin,
          );
          return;
        }
        authRateLimiter.clear(clientIp);

        if (req.method === "GET" && pathname === "/api/mesh/state") {
          const hasDb = await ensureSyncedDb(false);
          const onlyAction = reqUrl.searchParams.get("action_required") === "1";
          const limit = Math.min(100, Number.parseInt(reqUrl.searchParams.get("limit") ?? "25", 10) || 25);
          const costInfo = estimateAgentInfraCost(config.repoDir);
          if (!hasDb) {
            sendJson(
              res,
              200,
              {
                agent: { slug: config.slug, name: config.name, platform: costInfo.platformLabel },
                latestRun: null,
                items: [],
                exportedAt: new Date().toISOString(),
              },
              corsOrigin,
            );
            return;
          }
          const db = new AgentDatabase(serveDbPath, { readOnly: true });
          try {
            const latestRun = db.getRun() ?? null;
            const items = latestRun
              ? db
                  .queryItems({ runId: latestRun.runId, actionOnly: onlyAction })
                  .slice(0, limit)
              : [];
            sendJson(
              res,
              200,
              {
                agent: { slug: config.slug, name: config.name, platform: costInfo.platformLabel },
                latestRun,
                items,
                exportedAt: new Date().toISOString(),
              },
              corsOrigin,
            );
          } finally {
            db.close();
          }
          return;
        }

        if (req.method === "POST" && pathname === "/api/mesh/dispatch") {
          const parsedPayload = rawBody.trim()
            ? (JSON.parse(rawBody) as Record<string, unknown>)
            : {};
          const stored = await appendInboundWebhookEvent({
            dataDir: config.dataDir,
            storage,
            sourceId: "mesh",
            scheme: "hmac-sha256",
            payload: { ...parsedPayload, fromAgent: meshAuth.fromAgent ?? "peer" },
          });
          let triggered = false;
          if (reqUrl.searchParams.get("trigger") === "1" && storage.kind !== "none") {
            const trig: PipelineTriggerRequest = {
              requestId: `mesh-trig-${Date.now()}`,
              requestedAt: new Date().toISOString(),
              requestedBy: `mesh:${meshAuth.fromAgent ?? "peer"}`,
              handled: false,
            };
            await storage.putObject(STORAGE_KEYS.pipelineTrigger, JSON.stringify(trig, null, 2), {
              contentType: "application/json",
            });
            triggered = true;
          }
          sendJson(
            res,
            202,
            { accepted: true, eventId: stored.eventId, triggeredRun: triggered },
            corsOrigin,
          );
          return;
        }
      }

      // Signed Inbound Webhook Receiver (Clay HTTP API, GitHub, Slack Events, Stripe, Zendesk, custom webhooks)
      if (req.method === "POST" && pathname.startsWith("/api/webhooks/inbound/")) {
        const rawSourceId = decodeURIComponent(pathname.slice("/api/webhooks/inbound/".length));
        const sourceId = sanitizeWebhookSourceId(rawSourceId);

        // Look up configured signing secret env var from agent/connectors.json or fallback env vars BEFORE reading 1 MB body
        const connCfg = loadConnectorsConfig(config.repoDir);
        const matchingSpec = connCfg.sources.find(
          (s) =>
            (s.type === "clay" || s.type === "inbound-webhook") &&
            sanitizeWebhookSourceId(s.webhookSourceId ?? (s.type === "clay" ? "clay" : s.id)) ===
              sourceId,
        );
        const explicitSecretEnv =
          matchingSpec && "secretEnvVar" in matchingSpec ? matchingSpec.secretEnvVar : undefined;
        const sourceUpper = sourceId.toUpperCase().replace(/[^A-Z0-9_]/g, "_");
        const signingSecret = resolveWebhookEnvSecret(config.repoDir, [
          explicitSecretEnv,
          `INBOUND_WEBHOOK_SECRET_${sourceUpper}`,
          "INBOUND_WEBHOOK_SECRET",
        ]);

        if (!signingSecret || !hasCandidateWebhookAuthHeader(req.headers)) {
          const missingCheck = verifyInboundWebhookSignature({
            rawBody: "",
            headers: req.headers,
            secret: signingSecret,
          });
          authRateLimiter.recordFailure(clientIp);
          sendJson(
            res,
            401,
            {
              error: "Webhook signature verification failed",
              scheme: missingCheck.scheme,
              reason: missingCheck.reason,
            },
            corsOrigin,
          );
          return;
        }

        const rawBody = await readRequestBody(req, MAX_LARGE_POST_BYTES);
        const verification = verifyInboundWebhookSignature({
          rawBody,
          headers: req.headers,
          secret: signingSecret,
        });
        if (!verification.valid) {
          authRateLimiter.recordFailure(clientIp);
          sendJson(
            res,
            401,
            {
              error: "Webhook signature verification failed",
              scheme: verification.scheme,
              reason: verification.reason,
            },
            corsOrigin,
          );
          return;
        }
        authRateLimiter.clear(clientIp);

        let parsedPayload: unknown;
        try {
          parsedPayload = rawBody.trim() ? JSON.parse(rawBody) : {};
        } catch {
          parsedPayload = { rawText: rawBody };
        }

        const stored = await appendInboundWebhookEvent({
          dataDir: config.dataDir,
          storage,
          sourceId,
          scheme: verification.scheme,
          payload: parsedPayload,
        });

        const wakeupPayload: Record<string, unknown> =
          parsedPayload !== null &&
          typeof parsedPayload === "object" &&
          !Array.isArray(parsedPayload)
            ? (parsedPayload as Record<string, unknown>)
            : { payload: parsedPayload };
        fs.mkdirSync(config.dataDir, { recursive: true });
        const wakeupDecision = evaluateTierZeroWakeupFilter({
          dbPath: localAgentDbPath,
          sourceId,
          payload: wakeupPayload,
        });

        let triggered = false;
        if (
          (reqUrl.searchParams.get("trigger") === "1" ||
            wakeupDecision.decision === "wake_immediately") &&
          storage.kind !== "none"
        ) {
          const trig: PipelineTriggerRequest = {
            requestId: `wh-trig-${Date.now()}`,
            requestedAt: new Date().toISOString(),
            requestedBy: `webhook:${sourceId}`,
            ...(wakeupDecision.decision === "wake_immediately"
              ? { reason: wakeupDecision.reason }
              : {}),
            handled: false,
          };
          await storage.putObject(STORAGE_KEYS.pipelineTrigger, JSON.stringify(trig, null, 2), {
            contentType: "application/json",
          });
          triggered = true;
        }

        sendJson(
          res,
          202,
          {
            accepted: true,
            eventId: stored.eventId,
            sourceId: stored.sourceId,
            verifiedScheme: stored.verifiedScheme,
            triggeredRun: triggered,
            wakeupDecision,
          },
          corsOrigin,
        );
        return;
      }

      // Signed Two-Way Reply Webhook (Slack Events/Slash commands, Microsoft Teams Outgoing Webhooks, Inbound Email JSON)
      if (req.method === "POST" && pathname === "/api/webhooks/reply") {
        const replySecret = resolveWebhookEnvSecret(config.repoDir, [
          "REPLY_WEBHOOK_SECRET",
          "INBOUND_WEBHOOK_SECRET_REPLY",
          "INBOUND_WEBHOOK_SECRET",
        ]);

        if (!replySecret || !hasCandidateWebhookAuthHeader(req.headers)) {
          const missingCheck = verifyInboundWebhookSignature({
            rawBody: "",
            headers: req.headers,
            secret: replySecret,
          });
          authRateLimiter.recordFailure(clientIp);
          sendJson(
            res,
            401,
            {
              error: "Reply webhook signature verification failed",
              scheme: missingCheck.scheme,
              reason: missingCheck.reason,
            },
            corsOrigin,
          );
          return;
        }

        const rawBody = await readRequestBody(req, MAX_LARGE_POST_BYTES);
        const verification = verifyInboundWebhookSignature({
          rawBody,
          headers: req.headers,
          secret: replySecret,
        });
        if (!verification.valid) {
          authRateLimiter.recordFailure(clientIp);
          sendJson(
            res,
            401,
            {
              error: "Reply webhook signature verification failed",
              scheme: verification.scheme,
              reason: verification.reason,
            },
            corsOrigin,
          );
          return;
        }
        authRateLimiter.clear(clientIp);

        const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
        let parsedObj: Record<string, unknown> = {};
        if (contentType.includes("application/x-www-form-urlencoded")) {
          const params = new URLSearchParams(rawBody);
          params.forEach((v, k) => {
            parsedObj[k] = v;
          });
        } else {
          try {
            const candidate = rawBody.trim() ? JSON.parse(rawBody) : {};
            parsedObj =
              candidate && typeof candidate === "object"
                ? (candidate as Record<string, unknown>)
                : { text: rawBody };
          } catch {
            parsedObj = { text: rawBody };
          }
        }

        const envelope = extractInboundReplyEnvelope(parsedObj);
        if (envelope.slackChallenge !== undefined) {
          sendJson(res, 200, { challenge: envelope.slackChallenge }, corsOrigin);
          return;
        }

        const replyIntent = parseNaturalReplyIntent(envelope.text);
        const rawExplicitActor = [
          parsedObj.actorEmail,
          parsedObj.actor_email,
          parsedObj.user_email,
          parsedObj.email,
          parsedObj.authorEmail,
          parsedObj.actor,
          typeof parsedObj.from === "string"
            ? parsedObj.from
            : parsedObj.from && typeof parsedObj.from === "object"
              ? ((parsedObj.from as Record<string, unknown>).email ??
                  (parsedObj.from as Record<string, unknown>).address ??
                  (parsedObj.from as Record<string, unknown>).name)
              : undefined,
          parsedObj.From,
          parsedObj.sender,
          typeof parsedObj.user_name === "string" && parsedObj.user_name.includes("@")
            ? parsedObj.user_name
            : undefined,
        ].find((v): v is string => typeof v === "string" && v.trim().length > 0);

        let resolvedReplyActor = rawExplicitActor?.trim() || envelope.actor;
        if (
          replyIntent.kind !== "unknown" ||
          parsedObj.action === "approve_action" ||
          parsedObj.action === "dismiss_action"
        ) {
          const rbac = await evaluateTeamActionRbac({
            config,
            storage,
            actorEmail: rawExplicitActor,
          });
          if (!rbac.allowed) {
            sendJson(
              res,
              403,
              {
                ok: false,
                error:
                  rbac.error ??
                  "Forbidden: editor or admin role in /team required to execute reply actions",
                role: rbac.role,
              },
              corsOrigin,
            );
            return;
          }
          if (rawExplicitActor) {
            resolvedReplyActor = rbac.actorEmail;
          }
        }

        await ensureSyncedDb(true);
        fs.mkdirSync(path.dirname(serveDbPath), { recursive: true });
        if (storage.kind !== "none") {
          const actionKeys = await storage.listObjects(`${STORAGE_KEYS.actionDecisionsPrefix}/`);
          if (actionKeys.length > 0) {
            const overlayDb = new AgentDatabase(serveDbPath);
            try {
              for (const key of actionKeys) {
                if (!key.endsWith(".json")) continue;
                const rawObj = await storage.getObject(key);
                if (!rawObj) continue;
                try {
                  const parsed = JSON.parse(rawObj.data.toString("utf8")) as StagedActionRecord;
                  if (parsed.id && parsed.runId && parsed.status) {
                    overlayDb.upsertStagedAction(parsed);
                  }
                } catch {
                  // ignore malformed action record
                }
              }
            } finally {
              overlayDb.close();
            }
          }
        }
        const outcome = await executeInboundReply({
          config,
          dbPath: serveDbPath,
          storage,
          replyText: envelope.text,
          actor: resolvedReplyActor,
          channel: envelope.channel,
        });
        lastCheckedMs = 0;

        sendJson(
          res,
          outcome.ok ? 200 : 400,
          {
            ...outcome,
            verifiedScheme: verification.scheme,
            // Slack Slash Commands and Microsoft Teams Outgoing Webhooks render top-level `text` inline.
            text: outcome.replyMessage,
          },
          corsOrigin,
        );
        return;
      }

      // RFC 9728 OAuth Protected Resource discovery + OpenAPI 3.1 schema + Streamable HTTP /mcp
      // Enables claude.ai Web Connectors, ChatGPT Custom GPT Actions, Gemini, Copilot, and OpenBot
      const rawFwdProto =
        trustProxyHeaders && typeof req.headers["x-forwarded-proto"] === "string"
          ? req.headers["x-forwarded-proto"].split(",")[0]?.trim()
          : undefined;
      const reqProto =
        rawFwdProto === "https" || rawFwdProto === "http" ? rawFwdProto : "http";
      const reqHost =
        (trustProxyHeaders && typeof req.headers["x-forwarded-host"] === "string"
          ? req.headers["x-forwarded-host"].split(",")[0]?.trim()
          : undefined) ||
        req.headers.host ||
        `127.0.0.1:${config.ui.port}`;
      const inferredBaseUrl = `${reqProto}://${reqHost}`;

      if (req.method === "GET" && pathname === "/.well-known/oauth-protected-resource") {
        sendJson(res, 200, buildOAuthProtectedResourceMetadata(inferredBaseUrl), corsOrigin ?? "*");
        return;
      }

      if (req.method === "GET" && pathname === "/openapi.json") {
        sendJson(
          res,
          200,
          buildOnlineAiOpenApiSpec(inferredBaseUrl, config.name),
          corsOrigin ?? "*",
        );
        return;
      }

      if (req.method === "GET" && pathname.startsWith("/share/")) {
        const sendShareHtml = (status: number, html: string): void => {
          res.writeHead(status, {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Robots-Tag": "noindex, nofollow",
            ...buildHardenedSecurityHeaders({ referrerPolicy: "no-referrer" }),
          });
          res.end(html);
        };

        const rawSeg = pathname.slice("/share/".length).replace(/\/+$/, "");
        if (!rawSeg || rawSeg.includes("/")) {
          sendShareHtml(404, "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\" /><title>Share Link Not Found</title></head><body><h1>404 Share Link Not Found</h1></body></html>");
          return;
        }
        const rawToken = decodeURIComponent(rawSeg).trim();
        await ensureSyncedDb(false);

        const candidateDbs = Array.from(new Set([serveDbPath, localAgentDbPath])).filter((p) =>
          fs.existsSync(p),
        );

        let verifiedRecord: ClientShareLinkRecord | undefined;
        let matchedDbPath: string | undefined;
        let sawRevokedOrExpired = false;

        for (const dbCand of candidateDbs) {
          const check = verifyClientShareToken({ dbPath: dbCand, rawToken });
          if (check.reason === "revoked" || check.reason === "expired") {
            sawRevokedOrExpired = true;
            verifiedRecord = undefined;
            break;
          }
          if (check.valid && check.record && !verifiedRecord) {
            verifiedRecord = check.record;
            matchedDbPath = dbCand;
          }
        }

        if (sawRevokedOrExpired) {
          sendShareHtml(
            410,
            "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\" /><title>Share Link Expired or Revoked</title></head><body><h1>410 Client Share Link Expired or Revoked</h1><p>Request a fresh scoped link from your operator.</p></body></html>",
          );
          return;
        }

        if (!verifiedRecord) {
          sendShareHtml(
            404,
            "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\" /><title>Share Link Not Found</title></head><body><h1>404 Client Share Link Not Found</h1></body></html>",
          );
          return;
        }

        let latestRunCompletedAt: string | undefined;
        let rawItems: AgentItemRecord[] = [];
        const orderedDbs = matchedDbPath
          ? [matchedDbPath, ...candidateDbs.filter((p) => p !== matchedDbPath)]
          : candidateDbs;
        for (const dbCand of orderedDbs) {
          try {
            const rdb = new AgentDatabase(dbCand, { readOnly: true });
            try {
              const latestRun = rdb.getRun();
              if (latestRun) {
                latestRunCompletedAt = latestRun.finishedAt || latestRun.startedAt;
                rawItems = rdb.queryItems({ runId: latestRun.runId }).slice(0, 250);
                break;
              }
            } finally {
              rdb.close();
            }
          } catch {
            // Ignore unreadable candidate database
          }
        }

        const scopedItems = filterItemsForClientScope(rawItems, verifiedRecord.clientScope);
        sendShareHtml(
          200,
          renderClientScopedShareHtml({
            agentName: config.name,
            share: verifiedRecord,
            items: scopedItems,
            runCompletedAt: latestRunCompletedAt,
          }),
        );
        return;
      }

      if (pathname === "/mcp") {
        if (!config.ui.enabled && process.env.LIFTOFF_MCP_HTTP_ENABLED !== "true") {
          sendJson(
            res,
            404,
            { error: "Streamable HTTP /mcp is disabled when UI_ENABLED=false" },
            corsOrigin,
          );
          return;
        }
        await handleStreamableHttpMcpRequest({
          req,
          res,
          config,
          storage,
          resolveViewer: async (baseMcpViewer) => {
            const mcpTeamState = await loadTeamMultiplayerState(storage, config);
            return resolveViewerWithMultiplayerRole(baseMcpViewer, mcpTeamState);
          },
          onAuthFailure: () => authRateLimiter.recordFailure(clientIp),
          onAuthSuccess: () => authRateLimiter.clear(clientIp),
          mcpCtx: { cwd: config.repoDir, transport: "http" },
        });
        return;
      }

      // Signed HMAC Bidirectional Bot Bridges for Claude Duet, OpenAI Dots & OpenBot (`GET` & `POST`)
      if (
        (req.method === "GET" || req.method === "POST") &&
        (pathname === "/api/bridges/claude-duet" ||
          pathname === "/api/bridges/dots" ||
          pathname === "/api/bridges/openbot")
      ) {
        const provider =
          pathname === "/api/bridges/claude-duet"
            ? "claude-duet"
            : pathname === "/api/bridges/dots"
              ? "dots"
              : "openbot";

        if (req.method === "POST" && !hasCandidateWebhookAuthHeader(req.headers)) {
          const headerOnlyAuth = verifyBotBridgeHttpRequest({
            provider,
            method: req.method,
            pathnameAndSearch: `${reqUrl.pathname}${reqUrl.search}`,
            rawBody: "",
            headers: req.headers,
            config,
            req,
          });
          if (!headerOnlyAuth.valid) {
            authRateLimiter.recordFailure(clientIp);
            sendJson(
              res,
              401,
              {
                ok: false,
                bridge: provider,
                error: "Bot bridge signature verification failed",
                scheme: headerOnlyAuth.scheme,
                reason: headerOnlyAuth.reason,
              },
              corsOrigin,
            );
            return;
          }
        }

        const rawBody =
          req.method === "POST" ? await readRequestBody(req, MAX_LARGE_POST_BYTES) : "";
        const preAuth = verifyBotBridgeHttpRequest({
          provider,
          method: req.method,
          pathnameAndSearch: `${reqUrl.pathname}${reqUrl.search}`,
          rawBody,
          headers: req.headers,
          config,
          req,
        });
        if (!preAuth.valid) {
          authRateLimiter.recordFailure(clientIp);
          sendJson(
            res,
            401,
            {
              ok: false,
              bridge: provider,
              error: "Bot bridge signature verification failed",
              scheme: preAuth.scheme,
              reason: preAuth.reason,
            },
            corsOrigin,
          );
          return;
        }
        authRateLimiter.clear(clientIp);

        await ensureSyncedDb(req.method === "POST");
        fs.mkdirSync(path.dirname(serveDbPath), { recursive: true });
        const result = await handleBotBridgeHttpRequest({
          provider,
          req,
          reqUrl,
          rawBody,
          config,
          dbPath: serveDbPath,
          storage,
        });
        if (req.method === "POST" && result.statusCode < 400) {
          lastCheckedMs = 0;
        }
        sendJson(res, result.statusCode, result.payload, corsOrigin);
        return;
      }

      // Local-only Point-and-Click Setup Wizard (strictly disabled unless launched via `npm run setup`)
      if (enableLocalSetupWizard && localChecks && (pathname === "/setup" || pathname.startsWith("/setup/"))) {
        if (
          !isLoopbackRemoteAddress(req.socket?.remoteAddress) ||
          !isLoopbackHostHeader(req.headers.host)
        ) {
          sendJson(
            res,
            403,
            {
              error:
                "Forbidden: /setup is restricted to local loopback sockets and Host headers (127.0.0.1 / localhost).",
            },
            corsOrigin,
          );
          return;
        }
        if (req.method === "POST" && !isSafeBrowserMutationRequest(req)) {
          sendJson(
            res,
            403,
            { error: "Forbidden: cross-site POST to /setup blocked by CSRF protection." },
            corsOrigin,
          );
          return;
        }
        const localConfig = () => {
          const file = path.join(config.repoDir, "agent.config.env");
          if (!fs.existsSync(file) && config.storage.backend === "local") return config;
          return loadConfig({
            ...(fs.existsSync(file) ? parseEnvFileContent(fs.readFileSync(file, "utf8")) : {}),
            STORAGE_BACKEND: "local", AGENT_REPO_DIR: config.repoDir, AGENT_DATA_DIR: config.dataDir,
          });
        };
        const operator = authenticateRequest(req, config.ui);
        if (req.method === "POST" && ["/setup/trust", "/setup/explain", "/setup/offboard"].includes(pathname) && !operator?.isAdmin) {
          sendJson(res, 403, { error: "Open Setup Studio as the local administrator." });
          return;
        }
        if (req.method === "POST" && pathname === "/setup/offboard") {
          const params = new URLSearchParams(await readRequestBody(req, 4096));
          const ctx = { cwd: config.repoDir };
          try {
            if (params.has("nonce")) {
              const current = review;
              review = undefined;
              if (!current || current.expires < Date.now() || params.get("nonce") !== current.nonce) {
                throw new Error("This review expired. Select your agent again.");
              }
              if (fs.realpathSync(current.agent.dir) === fs.realpathSync(config.repoDir) && (localChecks.status()?.active || localChecks.status()?.busy)) {
                throw new Error("Pause local checks and wait for the current check to finish.");
              }
              const message = await confirmOffboard(ctx, current.agent.key, current.scope, current.token, params.get("phrase") ?? "");
              redirect(res, "/setup?flash=" + encodeURIComponent(message));
            } else {
              const plan = await previewOffboard(ctx, params.get("key") ?? "", params.get("scope") ?? "");
              review = { ...plan, expires: Date.now() + 300_000, nonce: crypto.randomUUID() };
              redirect(res, "/setup?review=" + review.nonce + "#offboard");
            }
          } catch (err) {
            redirect(res, "/setup?error=" + encodeURIComponent(scrubSecrets(err instanceof Error ? err.message : "Review your selection again.")));
          }
          return;
        }
        const trialSettings = async (local: AgentConfig) => {
          const file = path.join(local.repoDir, "agent.config.env");
          const env = fs.existsSync(file) ? parseEnvFileContent(fs.readFileSync(file, "utf8")) : {};
          const shared = [config.storage.backend, env.STORAGE_BACKEND, process.env.STORAGE_BACKEND].some(kind => kind && kind !== "local");
          const ctx = {
            repoDir: local.repoDir, dbPath: path.join(local.dataDir, "agent.db"),
            storage: createStorageAdapter(local), trustMode: local.trustMode,
          };
          const trust = shared ? undefined : await loadSharedTrustDialState(ctx).catch(() => undefined);
          const access = reviewRunAccess(local, trust?.stage);
          const saved = localChecks.status();
          const key = crypto.createHash("sha256").update(JSON.stringify([
            local.slug, local.name, local.cli, local.model, local.accountProfile, trust?.stage, access,
            saved?.key, saved?.results[0]?.at, loadConnectorsConfig(local.repoDir).notifications,
          ])).digest("hex");
          const trial = trust && operator?.isAdmin ? {
            name: local.name, stage: trust.stage, key, provider: [local.cli, local.model].filter(Boolean).join(" · "),
            explanation: trialResult?.key === key ? trialResult.text : undefined,
          } : undefined;
          return { access, trial, ctx };
        };
        if (req.method === "POST" && pathname === "/setup/explain") {
          try {
            const params = new URLSearchParams(await readRequestBody(req, 4096));
            const local = localConfig();
            const { trial } = await trialSettings(local);
            if (explaining || !trial || trial.stage !== "shadow" || trial.key !== params.get("key") || params.get("agree") !== "yes") {
              throw new Error("Review the latest results, confirm Shadow mode and allow one explanation.");
            }
            explaining = true;
            try {
              trialResult = { key: trial.key, text: await explainLatest(local, localChecks.status()) };
            } finally {
              explaining = false;
            }
            redirect(res, "/setup#trial");
          } catch (err) {
            redirect(res, "/setup?error=" + encodeURIComponent(scrubSecrets(err instanceof Error ? err.message : "Check the AI settings.")));
          }
          return;
        }
        if (req.method === "POST" && pathname === "/setup/trust") {
          try {
            const params = new URLSearchParams(await readRequestBody(req, 4096));
            const stage = params.get("stage");
            const { trial, ctx } = await trialSettings(localConfig());
            if (!trial || params.get("key") !== trial.key) throw new Error("Review the current agent and its destinations before changing modes.");
            if (stage !== "shadow" && !(stage === "approval" && trial.stage === "shadow" && params.get("agree") === "yes")) {
              throw new Error("Confirm how internal summaries will be sent.");
            }
            await setSharedTrustDialStage(ctx.storage, {
              repoDir: ctx.repoDir, dbPath: ctx.dbPath, stage, actorEmail: operator?.email ?? "local-setup",
            });
            const confirmed = await trialSettings(localConfig());
            if (confirmed.trial?.stage !== stage) throw new Error("Could not verify this mode. Check the dashboard before running.");
            redirect(res, "/setup?flash=AI+mode+saved.+No+run+started.#trial");
          } catch (err) {
            redirect(res, "/setup?error=" + encodeURIComponent(scrubSecrets(err instanceof Error ? err.message : "Check your AI settings.")));
          }
          return;
        }
        const saveCheck = async (records?: import("../agent/collector.ts").RawSignalItem[]) => {
          const current = localChecks.status();
          if (!current) return "/setup?flash=Settings+saved.+Review+your+connections.#step-guided";
          try {
            await localChecks.control("check", current.key, undefined, records);
            return "/setup#local-checks";
          } catch (err) {
            const message = err instanceof Error ? err.message : "Retry the check below.";
            return "/setup?error=" + encodeURIComponent("Source saved. " + message);
          }
        };
        if (req.method === "POST" && pathname === "/setup/schedule-preview") {
          try {
            const params = new URLSearchParams(await readRequestBody(req, 4096));
            sendJson(res, 200, previewSchedule(params.get("schedule") ?? "", params.get("timezone") ?? ""));
          } catch (err) {
            sendJson(res, 400, { error: scrubSecrets(err instanceof Error ? err.message : "Check the schedule.") });
          }
          return;
        }
        if (req.method === "GET" && pathname === "/setup/checks") {
          const state = localChecks.status();
          const last = state?.results[0];
          sendJson(res, 200, {
            active: Boolean(state?.active), last: last?.at ?? "",
            attention: last?.attention, comparedTo: last?.comparedTo, failed: Boolean(last?.error),
            panel: state?.active && reqUrl.searchParams.has("since") && reqUrl.searchParams.get("since") !== last?.at
              ? renderCheckCenter(state) : undefined,
          });
          return;
        }
        if (req.method === "POST" && pathname === "/setup/checks") {
          const params = new URLSearchParams(await readRequestBody(req));
          try {
            if (params.get("action") === "disconnect") {
              if (params.get("confirmed") !== "yes") throw new Error("Confirm which source you want to disconnect.");
              localChecks.disconnect(params.get("source") ?? "");
              redirect(res, "/setup?flash=Source+disconnected.+Review+access+with+the+provider+to+revoke+it.");
              return;
            }
            if (params.get("action") === "start" && localChecks.status()?.snapshot) {
              throw new Error("Paste updated rows or connect a live source to repeat checks.");
            }
            await localChecks.control(params.get("action") ?? "", params.get("source") ?? "", Number(params.get("interval")));
            redirect(res, "/setup#local-checks");
          } catch (err) {
            redirect(res, "/setup?error=" + encodeURIComponent(scrubSecrets(err instanceof Error ? err.message : "Check failed.")));
          }
          return;
        }
        if (req.method === "POST" && pathname === "/setup/delivery") {
          const params = new URLSearchParams(await readRequestBody(req));
          try {
            const outcome = params.get("outcome");
            const attempt = params.get("attempt");
            if (!attempt || !/^\d+$/.test(attempt) || params.get("confirmed") !== "yes") throw new Error("Check the destination first.");
            const selection = {
              config: localConfig(), runId: params.get("run") ?? "",
              destinationId: params.get("destination") ?? "", attempt: Number(attempt),
            };
            if (outcome !== "retry" && outcome !== "received" && outcome !== "missing" && outcome !== "dismiss") {
              throw new Error("Choose a valid recovery action.");
            }
            const result = outcome === "retry" ? await retryNotification(selection) : await resolveDelivery({ ...selection, outcome });
            redirect(res, "/setup?flash=" + encodeURIComponent(result.summary));
          } catch (err) {
            redirect(res, "/setup?error=" + encodeURIComponent(scrubSecrets(err instanceof Error ? err.message : "Check delivery history.")));
          }
          return;
        }
        if (req.method === "POST" && (pathname === "/setup/sheets" || pathname === "/setup/business-account")) {
          const params = new URLSearchParams(await readRequestBody(req));
          try {
            if (localChecks.status()?.active || localChecks.status()?.busy) throw new Error("Pause local checks before changing accounts.");
            const result = pathname === "/setup/sheets"
              ? await handleSheetsSetup(config.repoDir, params, req.headers.host ?? "", saveCheck)
              : await connectAccount(config.repoDir, params, saveCheck);
            redirect(res, result);
          } catch (err) {
            const message = scrubSecrets(err instanceof Error ? err.message : "Check the account connection.");
            redirect(res, "/setup?demo=" + encodeURIComponent(params.get("recipe_id") ?? "") + "&error=" + encodeURIComponent(message));
          }
          return;
        }
        if (req.method === "GET" && pathname === "/setup") {
          const demo = reqUrl.searchParams.get("demo");
          const demoRecipe = STARTER_RECIPES.find((r) => r.id === demo);
          const preflight = await runOnboardingPreflight();
          const local = localConfig();
          const { access, trial } = await trialSettings(local);
          const previewCard =
            demoRecipe || (!localChecks.status() && reqUrl.searchParams.get("preview") === "1")
              ? await runPracticePreview({
                  repoDir: config.repoDir,
                  recipeId: demoRecipe?.id,
                  skipLiveFetch: Boolean(demoRecipe),
                })
              : undefined;
          sendHtml(
            res,
            200,
            renderSetupWizardPage({
              repoDir: config.repoDir,
              preflight,
              access, trial, canOffboard: operator?.isAdmin === true,
              offboard: review && review.expires >= Date.now() && reqUrl.searchParams.get("review") === review.nonce ? review : undefined,
              previewCard,
              checks: localChecks.status(),
              pending: await listUnresolvedDeliveries(local).catch(() => null),
              flashMessage: reqUrl.searchParams.get("flash") ?? undefined,
              errorMessage: reqUrl.searchParams.get("error") ?? undefined,
            }),
          );
          return;
        }

        if (req.method === "POST" && pathname === "/setup/apply-recipe") {
          const params = new URLSearchParams(await readRequestBody(req, 256 * 1024));
          const recipeId = (params.get("recipe_id") ?? "").trim();
          try {
            const replace = params.get("replace") === "yes";
            const sourceUrl = params.get("source_url")?.trim() || undefined;
            if (localChecks.status()?.active || localChecks.status()?.busy) throw new Error("Pause local checks before changing sources.");
            const table = params.get("rows");
            const applied = table !== null
              ? applySpreadsheetRecipe(config.repoDir, recipeId, table, replace, params.get("refresh") === "yes")
              : applyStarterRecipe(config.repoDir, recipeId, {
                  sourceUrl,
                  sourceAuth: params.get("source_auth") === "yes",
                  replace,
                });
            redirect(
              res,
              localChecks.status() ? await saveCheck() : `/setup?preview=1&flash=${encodeURIComponent(
                `Saved "${applied.recipe.title}" on this computer. Setup did not start a schedule.`,
              )}#practice-preview-card`,
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            redirect(res, `/setup?demo=${encodeURIComponent(recipeId)}&error=${encodeURIComponent(msg)}`);
          }
          return;
        }

        if (req.method === "POST" && (pathname === "/setup/practice-preview" || pathname === "/setup/test-run")) {
          if (localChecks.status()) {
            redirect(res, await saveCheck());
            return;
          }
          redirect(
            res,
            `/setup?preview=1&flash=${encodeURIComponent(
              "Checked the saved source. No digest was sent.",
            )}#practice-preview-card`,
          );
          return;
        }

        if (req.method === "POST" && pathname === "/setup/oauth/start") {
          const params = new URLSearchParams(await readRequestBody(req));
          const providerRaw = (params.get("provider") ?? "slack").trim();
          const clientIdOverride = (params.get("client_id") ?? "").trim() || undefined;
          try {
            const provider = normalizeOAuthProvider(providerRaw);
            const hostHeader = req.headers.host || `127.0.0.1:${config.ui.port}`;
            const redirectUri = `http://${hostHeader}/setup/oauth/callback`;
            const built = buildOAuthAuthorizationUrl({
              repoDir: config.repoDir,
              provider,
              redirectUri,
              clientIdOverride,
            });
            redirect(res, built.authorizeUrl);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            redirect(res, `/setup?error=${encodeURIComponent(msg)}#step-connectors`);
          }
          return;
        }

        if (req.method === "GET" && pathname === "/setup/oauth/callback") {
          try {
            const errParam = reqUrl.searchParams.get("error");
            if (errParam) {
              throw new Error(`Browser OAuth canceled or denied: ${errParam}`);
            }
            const code = (reqUrl.searchParams.get("code") ?? "").trim();
            const state = (reqUrl.searchParams.get("state") ?? "").trim();
            const completed = await completeOAuthCallbackExchange({
              repoDir: config.repoDir,
              state,
              code,
            });
            const target = completed.sheetsRecipeId;
            if (target) localChecks.pause();
            const flash = encodeURIComponent(completed.plainEnglishMessage);
            redirect(res, target ? `/setup?demo=${target}&flash=${flash}#google-sheets-${target}` :
              `/setup?flash=${flash}#step-connectors`);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            redirect(res, `/setup?error=${encodeURIComponent(msg)}#step-connectors`);
          }
          return;
        }

        if (req.method === "POST" && pathname === "/setup/oauth/token-fallback") {
          const params = new URLSearchParams(await readRequestBody(req));
          const providerRaw = (params.get("provider") ?? "slack").trim();
          const tokenVal = (params.get("token_or_webhook") ?? "").trim();
          try {
            const saved = saveDeveloperTokenFallback({
              repoDir: config.repoDir,
              providerRaw,
              tokenOrWebhook: tokenVal,
            });
            redirect(
              res,
              `/setup?flash=${encodeURIComponent(saved.plainEnglishMessage)}#step-connectors`,
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            redirect(res, `/setup?error=${encodeURIComponent(msg)}#step-connectors`);
          }
          return;
        }

        if (req.method === "POST" && pathname === "/setup/prepare-tool") {
          const params = new URLSearchParams(await readRequestBody(req));
          const target = (params.get("target") ?? "cloudflare").trim();
          try {
            const prep = runGuidedSetupAction({
              targetRaw: target,
              action: "install_and_sign_in",
              repoDir: config.repoDir,
            });
            redirect(res, `/setup?flash=${encodeURIComponent(prep.plainEnglishMessage)}`);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            redirect(res, `/setup?error=${encodeURIComponent(msg)}`);
          }
          return;
        }

        if (req.method === "POST" && pathname === "/setup/import") {
          const params = new URLSearchParams(await readRequestBody(req));
          const sourceDir = (params.get("source_dir") ?? "").trim();
          try {
            const imported = importLocalAgentFolder(sourceDir, config.workspaceDir);
            const msg = `Imported ${imported.copiedPaths.length} file(s) into agent/workspace/${
              imported.skippedSecretFiles.length > 0
                ? ` (safely skipped ${imported.skippedSecretFiles.length} secret/dotenv file(s))`
                : ""
            }.`;
            redirect(res, `/setup?flash=${encodeURIComponent(msg)}`);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            redirect(res, `/setup?error=${encodeURIComponent(msg)}`);
          }
          return;
        }

        if (req.method === "POST" && pathname === "/setup/sync-local-mcps") {
          try {
            const synced = syncLocalMcpsToWorkspace({
              repoDir: config.repoDir,
              workspaceDir: config.workspaceDir,
            });
            const msg =
              synced.importedServers.length > 0
                ? `Imported ${synced.importedServers.length} local MCP connector(s) (${synced.importedServers
                    .map((s) => s.name)
                    .join(", ")}) into agent/workspace/.mcp.json!${
                    synced.extractedSecretEnvVars.length > 0
                      ? ` Scrubbed ${synced.extractedSecretEnvVars.length} secret(s) into gitignored .secrets.env.`
                      : ""
                  }`
                : "No external MCP servers found in local Claude, Codex, Gemini, or Cursor configs yet.";
            redirect(res, `/setup?flash=${encodeURIComponent(msg)}`);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            redirect(res, `/setup?error=${encodeURIComponent(msg)}`);
          }
          return;
        }

        if (req.method === "POST" && pathname === "/setup/add-connector") {
          const params = new URLSearchParams(await readRequestBody(req));
          const kind = (params.get("connector_kind") ?? "").trim();
          const target = (params.get("connector_target") ?? "").trim();
          try {
            if (kind.startsWith("mcp:")) {
              const presetId = kind.slice(4);
              const { preset } = enableMcpPreset(config.repoDir, config.workspaceDir, presetId);
              redirect(
                res,
                `/setup?flash=${encodeURIComponent(
                  `Enabled ${preset.label} in agent/workspace/.mcp.json! Required secret(s): ${preset.requiredEnvVars.join(", ")}`,
                )}`,
              );
              return;
            }

            const connCfg = loadConnectorsConfig(config.repoDir);
            if (kind === "slack-digest") {
              connCfg.notifications.push({
                id: `slack-digest-${Date.now()}`,
                type: "slack-webhook",
                webhookEnvVar: "SLACK_WEBHOOK_URL",
              });
              saveConnectorsConfig(config.repoDir, connCfg);
              redirect(
                res,
                `/setup?flash=${encodeURIComponent(
                  "Added outbound Slack digest! Set SLACK_WEBHOOK_URL via /secrets or .env.",
                )}`,
              );
              return;
            }
            if (kind === "teams-digest") {
              connCfg.notifications.push({
                id: `teams-digest-${Date.now()}`,
                type: "teams-webhook",
                webhookEnvVar: "TEAMS_WEBHOOK_URL",
              });
              saveConnectorsConfig(config.repoDir, connCfg);
              redirect(
                res,
                `/setup?flash=${encodeURIComponent(
                  "Added outbound Microsoft Teams digest! Set TEAMS_WEBHOOK_URL via /secrets or .env.",
                )}`,
              );
              return;
            }
            if (kind === "webhook-out") {
              connCfg.notifications.push({
                id: `webhook-${Date.now()}`,
                type: "webhook",
                url: target || undefined,
                urlEnvVar: target ? undefined : "OUTBOUND_WEBHOOK_URL",
              });
              saveConnectorsConfig(config.repoDir, connCfg);
              redirect(res, `/setup?flash=${encodeURIComponent("Added outbound webhook notification!")}`);
              return;
            }

            const id = `${kind}-${connCfg.sources.length + 1}`;
            if (kind === "slack") {
              connCfg.sources.push({
                id,
                type: "slack",
                channels: target.split(",").map((s) => s.trim()).filter(Boolean),
              });
            } else if (kind === "clickup") {
              connCfg.sources.push({
                id,
                type: "clickup",
                listIds: target.split(",").map((s) => s.trim()).filter(Boolean),
              });
            } else if (kind === "hubspot") {
              const objType =
                target === "deals" || target === "contacts" ? target : "tickets";
              connCfg.sources.push({ id, type: "hubspot", objectType: objType });
            } else if (kind === "linear") {
              connCfg.sources.push({ id, type: "linear", teamKey: target || undefined });
            } else if (kind === "github") {
              connCfg.sources.push({ id, type: "github", repo: target || "owner/repo" });
            } else if (kind === "jira") {
              connCfg.sources.push({
                id,
                type: "jira",
                jql: target || "statusCategory != Done ORDER BY updated DESC",
              });
            } else if (kind === "gmail") {
              connCfg.sources.push({
                id,
                type: "gmail",
                query: target || "is:unread newer_than:2d",
              });
            } else if (kind === "outlook") {
              connCfg.sources.push({
                id,
                type: "outlook",
                filter: target || "isRead eq false",
              });
            } else if (kind === "zendesk") {
              connCfg.sources.push({
                id,
                type: "zendesk",
                query: target || "type:ticket status<solved",
              });
            } else if (kind === "servicenow") {
              connCfg.sources.push({
                id,
                type: "servicenow",
                query: target || "active=true^ORDERBYDESCsys_updated_on",
              });
            } else if (kind === "clay") {
              connCfg.sources.push({
                id: "clay",
                type: "clay",
                webhookSourceId: target || "clay",
              });
            } else if (kind === "inbound-webhook") {
              connCfg.sources.push({
                id,
                type: "inbound-webhook",
                webhookSourceId: target || id,
              });
            } else if (kind === "bigquery" || kind === "sql-bigquery") {
              connCfg.sources.push({
                id: `sql-bigquery-${connCfg.sources.length + 1}`,
                type: "sql-poll",
                engine: "bigquery",
                maxBytesBilled: 1_073_741_824,
                query:
                  target ||
                  "SELECT id, title, summary, status, updated_at FROM `project.dataset.signals` ORDER BY updated_at DESC LIMIT 25",
              });
            } else if (kind === "snowflake" || kind === "sql-snowflake") {
              connCfg.sources.push({
                id: `sql-snowflake-${connCfg.sources.length + 1}`,
                type: "sql-poll",
                engine: "snowflake",
                query:
                  target ||
                  "SELECT id, title, summary, status, updated_at FROM ANALYTICS.PUBLIC.SIGNALS ORDER BY updated_at DESC LIMIT 25",
              });
            } else if (kind === "databricks" || kind === "sql-databricks") {
              connCfg.sources.push({
                id: `sql-databricks-${connCfg.sources.length + 1}`,
                type: "sql-poll",
                engine: "databricks",
                maxBytesBilled: 1_073_741_824,
                query:
                  target ||
                  "SELECT id, title, summary, status, updated_at FROM main.analytics.signals ORDER BY updated_at DESC LIMIT 25",
              });
            } else if (kind === "clickhouse" || kind === "sql-clickhouse") {
              connCfg.sources.push({
                id: `sql-clickhouse-${connCfg.sources.length + 1}`,
                type: "sql-poll",
                engine: "clickhouse",
                maxBytesBilled: 1_073_741_824,
                query:
                  target ||
                  "SELECT id, title, summary, status, updated_at FROM events_signals ORDER BY updated_at DESC LIMIT 25",
              });
            } else if (kind === "posthog" || kind === "sql-posthog") {
              connCfg.sources.push({
                id: `sql-posthog-${connCfg.sources.length + 1}`,
                type: "sql-poll",
                engine: "posthog",
                query:
                  target ||
                  "SELECT uuid AS id, event AS title, toString(properties) AS summary, timestamp AS updated_at FROM events ORDER BY timestamp DESC LIMIT 25",
              });
            } else if (kind === "dbt" || kind === "dbt-cloud") {
              const isJsonPath =
                target.endsWith(".json") || target.startsWith("./") || target.startsWith("/");
              const metrics =
                !isJsonPath && target
                  ? target.split(",").map((s) => s.trim()).filter(Boolean)
                  : undefined;
              connCfg.sources.push({
                id: `dbt-${connCfg.sources.length + 1}`,
                type: "dbt",
                ...(isJsonPath ? { manifestPath: target } : {}),
                ...(metrics && metrics.length > 0 ? { metrics } : {}),
              });
            } else if (kind === "sql-postgres" || kind === "sql-mysql" || kind === "sql-sqlite") {
              const engine =
                kind === "sql-postgres" ? "postgres" : kind === "sql-mysql" ? "mysql" : "sqlite";
              connCfg.sources.push({
                id,
                type: "sql-poll",
                engine,
                query:
                  target ||
                  "SELECT id, title, summary, status, updated_at FROM signals ORDER BY updated_at DESC LIMIT 25",
              });
            } else if (kind === "web-diff") {
              const urls = target
                ? target.split(",").map((s) => s.trim()).filter(Boolean)
                : ["https://example.com"];
              connCfg.sources.push({
                id,
                type: "web-diff",
                urls,
                onlyWhenChanged: true,
                emitOnFirstRun: true,
              });
            } else if (kind === "watched-folder" || kind === "gdrive-folder") {
              connCfg.sources.push({
                id: `watched-folder-${connCfg.sources.length + 1}`,
                type: "watched-folder",
                folderPath: target || "./agent/workspace/inbox",
                mode: kind === "gdrive-folder" ? "gdrive" : "auto",
              });
            } else if (kind === "http-json") {
              connCfg.sources.push({ id, type: "http-json", url: target });
            } else if (normalizeBotBridgeProvider(kind)) {
              const bridge = configureBotBridge(
                config.repoDir,
                config.workspaceDir,
                normalizeBotBridgeProvider(kind)!,
                { targetUrl: target || undefined },
              );
              redirect(
                res,
                `/setup?flash=${encodeURIComponent(
                  `Configured ${bridge.label} (${bridge.endpointPath})!`,
                )}`,
              );
              return;
            } else if (kind === "computer-use") {
              addConnectorPreset(config.repoDir, config.workspaceDir, "computer-use", {
                target: target || "https://example.com",
              });
              redirect(
                res,
                `/setup?flash=${encodeURIComponent(
                  "Added read-only Computer-Use portal connector!",
                )}`,
              );
              return;
            } else if (
              kind === "wordpress" ||
              kind === "webflow" ||
              kind === "shopify" ||
              kind === "hubspot-cms" ||
              kind === "ghost" ||
              kind === "contentful" ||
              kind === "strapi" ||
              kind === "cms-rest"
            ) {
              addConnectorPreset(config.repoDir, config.workspaceDir, kind, {
                target: target || "https://example.com",
              });
              redirect(
                res,
                `/setup?flash=${encodeURIComponent(
                  `Added draft-first "${kind}" CMS connector to agent/connectors.json!`,
                )}`,
              );
              return;
            } else {
              throw new Error(`Unknown connector kind "${kind}"`);
            }
            saveConnectorsConfig(config.repoDir, connCfg);
            redirect(
              res,
              `/setup?flash=${encodeURIComponent(`Added zero-code "${kind}" connector to agent/connectors.json!`)}`,
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            redirect(res, `/setup?error=${encodeURIComponent(msg)}`);
          }
          return;
        }

        if (req.method === "POST" && pathname === "/setup/save-artifact") {
          const params = new URLSearchParams(await readRequestBody(req, MAX_LARGE_POST_BYTES));
          const artifactUrl = (params.get("artifact_url") ?? "").trim();
          const artifactKindRaw = params.get("artifact_kind");
          const explicitKind =
            artifactKindRaw === "react"
              ? "react"
              : artifactKindRaw === "html"
                ? "html"
                : undefined;
          const code = (params.get("artifact_code") ?? "").trim();
          try {
            if (!artifactUrl && !code) {
              throw new Error(
                "Paste your Artifact / prototype URL (or drop its source code into the fallback box).",
              );
            }
            const rep = await replicateArtifactToCloudAgent({
              repoDir: config.repoDir,
              urlOrPath: artifactUrl || undefined,
              rawCode: code || undefined,
              explicitKind,
              autoSync: params.get("auto_sync") === "true",
            });
            if (rep.status !== "ok") {
              redirect(
                res,
                `/setup?error=${encodeURIComponent(
                  `${rep.gateReason ?? "Could not fetch URL directly."} ${rep.nextStepHint ?? ""}`.trim(),
                )}`,
              );
              return;
            }
            const connectorNote =
              rep.wiredConnectors.length > 0
                ? ` Auto-wired connectors: ${rep.wiredConnectors.join(", ")}.`
                : "";
            redirect(
              res,
              `/setup?flash=${encodeURIComponent(
                `Replicated "${rep.inferredTitle}" (${path.basename(rep.artifactPath ?? "artifact")}) + generated agent/RUBRIC.md!${connectorNote}`,
              )}`,
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            redirect(res, `/setup?error=${encodeURIComponent(msg)}`);
          }
          return;
        }

        if (req.method === "POST" && pathname === "/setup/save") {
          const params = new URLSearchParams(await readRequestBody(req));
          try {
            const settingsPath = path.join(config.repoDir, "agent.config.env");
            const current: Record<string, string> = fs.existsSync(settingsPath) ? parseEnvFileContent(fs.readFileSync(settingsPath, "utf8")) : {};
            if (savedScheduleWarning(current) && params.get("replace_timer") !== current.AGENT_SCHEDULE_ONCALENDAR) {
              throw new Error("Confirm the replacement of the saved timer under Advanced setup before saving.");
            }
            const schedule = params.get("schedule") ?? "";
            if (!schedule.trim()) throw new Error("Enter a schedule or choose a preset.");
            const cliRaw = (params.get("cli") ?? "claude") as CliProvider;
            const modeRaw = (params.get("mode") ?? "hybrid") as
              | "pipeline"
              | "workspace"
              | "hybrid"
              | "team";
            const saved = saveWizardSettings(config.repoDir, {
              agentName: params.get("agent_name") ?? "My Autonomous Agent",
              agentSlug: current.AGENT_SLUG,
              cli: cliRaw,
              fallbackChain: params.get("fallback_chain") ?? undefined,
              quotaPolicy: params.get("quota_policy") === "pause" ? "pause" : "automatic",
              mode: modeRaw,
              selfImproveMode:
                (params.get("self_improve_mode") as "off" | "propose" | "autonomous" | null) ??
                "propose",
              scheduleInput: schedule,
              timezone: params.get("timezone") ?? "America/New_York",
              uiEnabled: params.get("ui_enabled") === "true",
              adminEmails: params.get("admin_emails") ?? "",
              gcpProjectId: params.get("gcp_project_id") ?? undefined,
              rubricContent: params.get("rubric_content") ?? undefined,
            });
            redirect(
              res,
              `/setup?flash=${encodeURIComponent(
                `Saved AI schedule (${saved.scheduleSummary}). Saving alone does not start the agent.`,
              )}`,
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            redirect(res, `/setup?error=${encodeURIComponent(msg)}`);
          }
          return;
        }

        if (req.method === "POST" && pathname === "/setup/install-mcp") {
          try {
            const installed = installLiftoffMcpToLocalClients({ agentRepoDir: config.repoDir });
            redirect(
              res,
              `/setup?flash=${encodeURIComponent(
                `Connected your local Claude Desktop, Claude Code, Codex & Gemini (${installed.length} apps) to this agent's SQLite brain!`,
              )}`,
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            redirect(res, `/setup?error=${encodeURIComponent(msg)}`);
          }
          return;
        }

      }

      if (!config.ui.enabled) {
        sendJson(res, 404, { error: "UI is disabled (UI_ENABLED=false)" }, corsOrigin);
        return;
      }

      const baseViewer = authenticateRequest(req, config.ui);
      if (!baseViewer) {
        authRateLimiter.recordFailure(clientIp);
        if (config.ui.authMode === "token") {
          res.writeHead(401, {
            "WWW-Authenticate": 'Basic realm="Agent UI", charset="UTF-8"',
            "Content-Type": "application/json; charset=utf-8",
            ...buildHardenedSecurityHeaders(),
          });
          res.end(JSON.stringify({ error: "Unauthorized: valid UI_AUTH_TOKEN required" }));
          return;
        }
        sendJson(
          res,
          401,
          { error: `Unauthorized: ${config.ui.authMode} identity header missing or invalid` },
          corsOrigin,
        );
        return;
      }
      authRateLimiter.clear(clientIp);
      const teamState = await loadTeamMultiplayerState(storage, config);
      const viewer = resolveViewerWithMultiplayerRole(baseViewer, teamState);
      const signIn = viewer.via + "/" + viewer.role;
      if (!enableLocalSetupWizard && config.ui.enabled && lastSignIn !== signIn &&
          recordControl(config.dataDir, "dashboardSignIn", viewer.via) &&
          recordControl(config.dataDir, "dashboardRole", viewer.role)) {
        lastSignIn = signIn;
      }

      if (
        (req.method === "POST" || req.method === "DELETE") &&
        !isSafeBrowserMutationRequest(req, corsOrigin, trustProxyHeaders)
      ) {
        sendJson(
          res,
          403,
          { error: "Forbidden: cross-site or null-origin mutation blocked by CSRF protection." },
          corsOrigin,
        );
        return;
      }

      const forceRefresh = reqUrl.searchParams.get("refresh") === "1";

      if (req.method === "GET" && pathname === "/api/pqc") {
        sendJson(res, 200, inspectPqcCapabilities(), corsOrigin);
        return;
      }

      if (req.method === "GET" && pathname === "/api/trust-dial") {
        await ensureSyncedDb(forceRefresh);
        const dbTarget = fs.existsSync(localAgentDbPath) ? localAgentDbPath : serveDbPath;
        sendJson(res, 200, await loadSharedTrustDialState({
          repoDir: config.repoDir, dbPath: dbTarget, storage, trustMode: config.trustMode,
        }), corsOrigin);
        return;
      }

      // --- JSON API Routes (supports custom external UIs on Vercel / Cloudflare / etc.) ---
      if (req.method === "GET" && pathname === "/api/status") {
        const hasDb = await ensureSyncedDb(forceRefresh);
        const pipelineStatus = await readPipelineStatus();
        let latestRun = null;
        if (hasDb) {
          const db = new AgentDatabase(serveDbPath, { readOnly: true });
          try {
            latestRun = db.getRun() ?? null;
          } finally {
            db.close();
          }
        }
        const updateAdvisory = readCachedUpdateAdvisory({ repoDir: config.repoDir });
        sendJson(
          res,
          200,
          {
            runtimeVersion: getInstalledLiftoffVersion(),
            ...(updateAdvisory ? { updateAdvisory } : {}),
            agent: { slug: config.slug, name: config.name, cli: config.cli, mode: config.mode },
            storage: { backend: storage.kind, dbVersion: cachedVersion || null },
            viewer,
            pipelineStatus,
            latestRun,
          },
          corsOrigin,
        );
        return;
      }

      if (req.method === "GET" && pathname === "/api/cost") {
        const currentCost = estimateAgentInfraCost(config.repoDir);
        const fleetDirs = discoverFleetDirectories({ cwd: config.repoDir, includeCwd: true });
        const fleetCost = estimateFleetInfraCost(fleetDirs);
        sendJson(
          res,
          200,
          {
            agent: currentCost,
            fleet: fleetCost,
          },
          corsOrigin,
        );
        return;
      }

      if (req.method === "GET" && pathname === "/api/roi") {
        const hasDb = await ensureSyncedDb(true);
        const hasRemoteDb =
          storage.kind !== "none" ? Boolean(await storage.statObject(STORAGE_KEYS.db)) : false;
        const roiDbPath =
          !hasRemoteDb && fs.existsSync(localAgentDbPath)
            ? localAgentDbPath
            : hasDb
              ? serveDbPath
              : localAgentDbPath;
        const daysParam = reqUrl.searchParams.get("days");
        const daysParsed = daysParam ? Number.parseInt(daysParam, 10) : 7;
        const report = computeWeeklyRoiLedger({
          repoDir: config.repoDir,
          dbPath: roiDbPath,
          days: Number.isFinite(daysParsed) ? daysParsed : 7,
        });
        sendJson(
          res,
          200,
          {
            ...report,
            digestMarkdown: formatWeeklyRoiDigestMarkdown(report),
          },
          corsOrigin,
        );
        return;
      }

      if (req.method === "GET" && pathname === "/api/blueprints") {
        const categoryFilter = reqUrl.searchParams.get("category")?.trim().toLowerCase();
        const blueprints = categoryFilter
          ? CURATED_BLUEPRINTS.filter((bp) => bp.category === categoryFilter)
          : CURATED_BLUEPRINTS;
        sendJson(
          res,
          200,
          {
            count: blueprints.length,
            blueprints,
          },
          corsOrigin,
        );
        return;
      }

      if (req.method === "GET" && pathname === "/api/autopilot") {
        const bundle = buildZeroTerminalLaunchBundle({ publicBaseUrl: inferredBaseUrl });
        sendJson(
          res,
          200,
          {
            ...bundle,
            openApiSchemaUrl: `${inferredBaseUrl}/openapi.json`,
            oauthProtectedResourceUrl: `${inferredBaseUrl}/.well-known/oauth-protected-resource`,
          },
          corsOrigin,
        );
        return;
      }

      if (pathname === "/api/brain" && (req.method === "GET" || req.method === "POST")) {
        await ensureSyncedDb(true);
        const brainDbPath = fs.existsSync(localAgentDbPath) ? localAgentDbPath : serveDbPath;
        fs.mkdirSync(path.dirname(brainDbPath), { recursive: true });
        ensureTeamBrainSchema(brainDbPath);
        if (req.method === "GET") {
          const q = reqUrl.searchParams.get("q") ?? "";
          const entityId = reqUrl.searchParams.get("entity") ?? undefined;
          const result = queryTeamBrain({
            dbPath: brainDbPath,
            query: q,
            viewerEmail: viewer.email,
            isAdmin: viewer.isAdmin,
            entityId,
          });
          sendJson(res, 200, result, corsOrigin);
          return;
        }
        const body = JSON.parse((await readRequestBody(req)) || "{}") as Record<string, unknown>;
        if (body.action === "audit_migration") {
          if (!viewer.isAdmin) {
            sendJson(res, 403, { error: "Editor role required to run migration audit." }, corsOrigin);
            return;
          }
          const repoRoot = path.resolve(config.repoDir);
          const requestedDir =
            typeof body.sourceDir === "string" && body.sourceDir.trim()
              ? path.resolve(repoRoot, body.sourceDir.trim())
              : repoRoot;
          if (
            !enableLocalSetupWizard &&
            requestedDir !== repoRoot &&
            !requestedDir.startsWith(`${repoRoot}${path.sep}`)
          ) {
            sendJson(
              res,
              400,
              { error: "Remote migration audit sourceDir must stay inside the agent repository." },
              corsOrigin,
            );
            return;
          }
          const plan = auditKnowledgeRepoForTeamBrain({
            sourceDir: requestedDir,
            dbPath: brainDbPath,
            apply: body.apply === true,
          });
          sendJson(res, 200, plan, corsOrigin);
          return;
        }
        const entityId = String(body.entityId ?? "general").trim() || "general";
        if (typeof body.entityName === "string" && body.entityName.trim()) {
          upsertBrainEntity({
            dbPath: brainDbPath,
            entityId,
            kind: "client",
            name: body.entityName.trim(),
            aclEmails: Array.isArray(body.aclEmails) ? body.aclEmails.map(String) : [],
          });
        }
        if (typeof body.verdict === "string" && body.verdict.trim()) {
          const v = recordBrainVerdict({
            dbPath: brainDbPath,
            entityId,
            title: String(body.title ?? "Team Verdict"),
            verdict: body.verdict.trim(),
            decidedBy: viewer.email,
          });
          sendJson(res, 200, { ok: true, verdict: v }, corsOrigin);
          return;
        }
        const rawProv = String(body.provenance ?? "LIVE").toUpperCase();
        const provenance =
          rawProv === "CANON" || rawProv === "INFERENCE" ? rawProv : "LIVE";
        const fact = recordAtomicFact({
          dbPath: brainDbPath,
          entityId,
          provenance,
          claim: String(body.claim ?? ""),
          verifiedBy: provenance === "CANON" ? viewer.email : undefined,
          sourceRef: String(body.sourceRef ?? "online-ai-api"),
        });
        sendJson(res, 200, { ok: true, fact }, corsOrigin);
        return;
      }

      if (req.method === "GET" && pathname === "/api/watchdog") {
        const probe = reqUrl.searchParams.get("probe") === "1";
        if (!probe && storage.kind !== "none") {
          const cachedWd = await storage.getObject(STORAGE_KEYS.watchdogStatus);
          if (cachedWd) {
            sendJson(res, 200, JSON.parse(cachedWd.data.toString("utf8")), corsOrigin);
            return;
          }
        }
        const report = await runWatchdogHealthCheck({
          config,
          storage,
          executor: new ProcessSubscriptionCliExecutor(),
        });
        sendJson(res, 200, report, corsOrigin);
        return;
      }

      if (req.method === "GET" && pathname === "/api/staging-twins") {
        await ensureSyncedDb(forceRefresh);
        const twinsById = new Map<string, ReturnType<typeof listDraftStagingTwins>[number]>();
        for (const candidateDb of [serveDbPath, localAgentDbPath]) {
          if (!fs.existsSync(candidateDb)) continue;
          for (const t of listDraftStagingTwins(candidateDb)) {
            if (!twinsById.has(t.twinId)) twinsById.set(t.twinId, t);
          }
        }
        const twins = [...twinsById.values()];
        sendJson(res, 200, { count: twins.length, twins }, corsOrigin);
        return;
      }

      if (req.method === "GET" && pathname === "/api/recommend") {
        const goal = (reqUrl.searchParams.get("q") ?? reqUrl.searchParams.get("goal") ?? "").trim();
        if (!goal) {
          sendJson(
            res,
            400,
            { error: "Pass ?q=<plain-English workflow goal> to receive a stitched stack recommendation." },
            corsOrigin,
          );
          return;
        }
        try {
          sendJson(res, 200, recommendAgentArchitecture(goal), corsOrigin);
        } catch (err) {
          sendJson(res, 400, { error: scrubSecrets(err instanceof Error ? err.message : "Check the requested schedule.") }, corsOrigin);
        }
        return;
      }

      if (pathname === "/api/connector-requests") {
        if (req.method === "GET") {
          const requests = listMissingConnectorRequests(config.repoDir);
          sendJson(res, 200, { count: requests.length, requests }, corsOrigin);
          return;
        }
        if (req.method === "POST") {
          if (!viewer.canEdit) {
            sendJson(res, 403, { error: "Forbidden: editor or admin role required" }, corsOrigin);
            return;
          }
          const body = JSON.parse((await readRequestBody(req)) || "{}") as Record<string, unknown>;
          const connectorName = String(body.connectorName ?? body.name ?? "").trim();
          if (!connectorName) {
            sendJson(res, 400, { error: "connectorName is required." }, corsOrigin);
            return;
          }
          const saved = recordMissingConnectorRequest({
            repoDir: config.repoDir,
            connectorName,
            useCase: typeof body.useCase === "string" ? body.useCase : undefined,
            requestedBy: viewer.email,
          });
          sendJson(res, 200, { ok: true, request: saved }, corsOrigin);
          return;
        }
      }

      if (req.method === "GET" && pathname === "/api/actions") {
        const hasDb = await ensureSyncedDb(forceRefresh);
        const hasLocalDb = fs.existsSync(localAgentDbPath);
        if (!hasDb && !hasLocalDb) {
          sendJson(res, 200, { enabled: config.actionQueue.enabled, actions: [] }, corsOrigin);
          return;
        }
        const byId = new Map<string, StagedActionRecord>();
        for (const candidateDb of [localAgentDbPath, serveDbPath]) {
          if (!fs.existsSync(candidateDb)) continue;
          try {
            const db = new AgentDatabase(candidateDb, { readOnly: true });
            try {
              for (const a of db.listStagedActions({ limit: 60 })) {
                byId.set(a.id, a);
              }
            } finally {
              db.close();
            }
          } catch {
            // Skip if candidate DB has no staged_actions table yet
          }
        }
        const actionKeys =
          storage.kind !== "none"
            ? await storage.listObjects(`${STORAGE_KEYS.actionDecisionsPrefix}/`)
            : [];
        for (const key of actionKeys) {
          if (!key.endsWith(".json")) continue;
          const rawObj = await storage.getObject(key);
          if (!rawObj) continue;
          try {
            const parsed = JSON.parse(rawObj.data.toString("utf8")) as StagedActionRecord;
            if (parsed.id) byId.set(parsed.id, parsed);
          } catch {
            // ignore
          }
        }
        sendJson(
          res,
          200,
          { enabled: config.actionQueue.enabled, actions: [...byId.values()] },
          corsOrigin,
        );
        return;
      }

      if (req.method === "POST" && pathname === "/operations/recovery") {
        if (!viewer.isAdmin || !opts.daemonSchedule) {
          sendJson(res, 403, { error: "Only an admin on the running daemon can change its schedule settings." }, corsOrigin);
          return;
        }
        const minutes = new URLSearchParams(await readRequestBody(req)).get("minutes") ?? "";
        if (!/^(0|[1-9]\d{0,3})$/.test(minutes) || Number(minutes) > 1440) {
          sendJson(res, 400, { error: "Choose a window between 1 and 1440 minutes or turn recovery off." }, corsOrigin);
          return;
        }
        const { calendar, live } = opts.daemonSchedule();
        configureRecovery(config.dataDir, Number(minutes), live.paused ? "" : calendar);
        redirect(res, "/operations?flash=" + (minutes === "0" ? "Recovery+disabled" : "Recovery+window+saved"));
        return;
      }

      if (req.method === "POST" && pathname === "/operations/review") {
        if (!viewer.isAdmin) {
          sendJson(res, 403, { error: "Only admins can review coding changes." }, corsOrigin);
          return;
        }
        const fields = new URLSearchParams(await readRequestBody(req));
        try {
          decidePatch(config, fields.get("action_id") ?? "", fields.get("review_digest") ?? "",
            fields.get("decision") ?? "", viewer.email);
          redirect(res, "/operations?view=approvals&flash=Coding+decision+recorded");
        } catch {
          redirect(res, "/operations?view=approvals&flash=Decision+not+saved.+Check+the+patch,+project+revision+and+edit+permissions.");
        }
        return;
      }

      if (req.method === "POST" && pathname === "/actions/decide") {
        if (!viewer.canEdit) {
          sendJson(res, 403, { error: "Forbidden: editor or admin role required" }, corsOrigin);
          return;
        }
        await ensureSyncedDb(true);
        const rawBody = await readRequestBody(req);
        const contentType = req.headers["content-type"] ?? "";
        let actionId = "";
        let decision: "approve" | "dismiss" = "approve";
        let expectedDigest: string | undefined;
        let overrideTarget: string | undefined;
        let overridePayload: Record<string, unknown> | undefined;

        if (contentType.includes("application/json")) {
          const parsed = JSON.parse(rawBody) as {
            action_id?: string;
            decision?: string;
            target?: string;
            payload?: Record<string, unknown>;
          };
          actionId = (parsed.action_id ?? "").trim();
          decision = parsed.decision === "dismiss" ? "dismiss" : "approve";
          overrideTarget = parsed.target;
          overridePayload = parsed.payload;
        } else {
          const params = new URLSearchParams(rawBody);
          actionId = (params.get("action_id") ?? "").trim();
          expectedDigest = params.get("review_digest") ?? undefined;
          if (expectedDigest !== undefined && !["approve", "dismiss"].includes(params.get("decision") ?? "")) {
            sendJson(res, 400, { error: "Choose approve or dismiss." }, corsOrigin);
            return;
          }
          decision = params.get("decision") === "dismiss" ? "dismiss" : "approve";
          overrideTarget = params.get("target") ?? undefined;
          const payloadRaw = (params.get("payload_json") ?? "").trim();
          if (payloadRaw) {
            overridePayload = JSON.parse(payloadRaw) as Record<string, unknown>;
          }
        }

        let targetDbPath = serveDbPath;
        if (fs.existsSync(localAgentDbPath)) {
          let existsInServe = false;
          if (fs.existsSync(serveDbPath)) {
            try {
              const sdb = new AgentDatabase(serveDbPath, { readOnly: true });
              try {
                existsInServe = Boolean(sdb.getStagedAction(actionId));
              } finally {
                sdb.close();
              }
            } catch {
              existsInServe = false;
            }
          }
          if (!existsInServe) {
            targetDbPath = localAgentDbPath;
          }
        }

        try {
          const updated = await decideAndExecuteStagedAction({
            dbPath: targetDbPath,
            trustMode: config.trustMode,
            repoDir: config.repoDir,
            storage,
            actionId,
            decision,
            actorEmail: viewer.email,
            expectedDigest,
            overrideTarget,
            overridePayload,
          });
          if (targetDbPath !== localAgentDbPath && fs.existsSync(localAgentDbPath)) {
            try {
              const ldb = new AgentDatabase(localAgentDbPath);
              try {
                ldb.upsertStagedAction(updated);
              } finally {
                ldb.close();
              }
            } catch {
              // Best-effort sync to localAgentDbPath
            }
          }
          await recordTeamActivity(storage, config, {
            actorEmail: viewer.email,
            kind: "override",
            summary: `${decision === "approve" ? "Approved & executed" : "Dismissed"} staged action "${updated.title}" (${updated.status})`,
          });
          if (expectedDigest !== undefined) {
            redirect(res, "/operations?view=approvals&flash=" + encodeURIComponent("Action " + updated.status));
          } else if (req.headers.accept?.includes("application/json") || contentType.includes("application/json")) {
            sendJson(res, 200, updated, corsOrigin);
          } else {
            redirect(
              res,
              `/actions?flash=${encodeURIComponent(
                `${updated.title}: ${updated.executionResult ?? updated.status}`,
              )}`,
            );
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (expectedDigest !== undefined) {
            redirect(res, "/operations?view=approvals&flash=Decision+unconfirmed.+Check+past+actions+and+the+destination+before+retrying.");
          } else if (req.headers.accept?.includes("application/json") || contentType.includes("application/json")) {
            sendJson(res, 400, { error: msg }, corsOrigin);
          } else {
            redirect(res, `/actions?flash=${encodeURIComponent(`Note: ${msg}`)}`);
          }
        }
        return;
      }

      if (req.method === "POST" && pathname === "/actions/undo") {
        if (!viewer.canEdit) {
          sendJson(res, 403, { error: "Forbidden: editor or admin role required" }, corsOrigin);
          return;
        }
        await ensureSyncedDb(true);
        const rawBody = await readRequestBody(req);
        const contentType = req.headers["content-type"] ?? "";
        let actionId: string | undefined;
        if (contentType.includes("application/json")) {
          const parsed = JSON.parse(rawBody || "{}") as { action_id?: string };
          actionId = parsed.action_id?.trim() || undefined;
        } else {
          const params = new URLSearchParams(rawBody);
          actionId = params.get("action_id")?.trim() || undefined;
        }

        let targetDbPath = fs.existsSync(serveDbPath) ? serveDbPath : localAgentDbPath;
        if (actionId && fs.existsSync(localAgentDbPath)) {
          let existsInServe = false;
          if (fs.existsSync(serveDbPath)) {
            try {
              const sdb = new AgentDatabase(serveDbPath, { readOnly: true });
              try {
                existsInServe = Boolean(sdb.getStagedAction(actionId));
              } finally {
                sdb.close();
              }
            } catch {
              existsInServe = false;
            }
          }
          if (!existsInServe) targetDbPath = localAgentDbPath;
        }

        const undoRes = await undoExecutedAction({
          dbPath: targetDbPath,
          repoDir: config.repoDir,
          actionId,
          actor: viewer.email,
        });

        if (undoRes.ok && undoRes.record && storage.kind !== "none") {
          try {
            const rdb = new AgentDatabase(targetDbPath, { readOnly: true });
            try {
              const updatedStaged = rdb.getStagedAction(undoRes.record.actionId);
              if (updatedStaged) {
                await storage.putObject(
                  `${STORAGE_KEYS.actionDecisionsPrefix}/${updatedStaged.id}.json`,
                  JSON.stringify(updatedStaged, null, 2),
                  { contentType: "application/json" },
                );
              }
            } finally {
              rdb.close();
            }
          } catch {
            // Best-effort decision sync
          }
        }

        if (req.headers.accept?.includes("application/json") || contentType.includes("application/json")) {
          sendJson(res, undoRes.ok ? 200 : 400, undoRes, corsOrigin);
        } else {
          redirect(res, `/actions?flash=${encodeURIComponent(undoRes.message)}`);
        }
        return;
      }

      if (req.method === "GET" && pathname === "/api/data") {
        const hasDb = await ensureSyncedDb(forceRefresh);
        const pipelineStatus = await readPipelineStatus();
        if (!hasDb) {
          sendJson(
            res,
            200,
            {
              agentName: config.name,
              viewer,
              run: null,
              runs: [],
              items: [],
              annotations: [],
              pipelineStatus,
            },
            corsOrigin,
          );
          return;
        }
        const db = new AgentDatabase(serveDbPath, { readOnly: true });
        try {
          const runs = db.listRuns(30);
          const wantedRunId = reqUrl.searchParams.get("run") ?? undefined;
          const activeRun = db.getRun(wantedRunId) ?? runs[0] ?? null;
          const items = activeRun ? db.queryItems({ runId: activeRun.runId }) : [];
          const annotations = db.listAnnotations(undefined, undefined, 30);
          sendJson(
            res,
            200,
            {
              agentName: config.name,
              viewer,
              run: activeRun,
              runs,
              items,
              annotations,
              pipelineStatus,
            },
            corsOrigin,
          );
        } finally {
          db.close();
        }
        return;
      }

      if (req.method === "GET" && pathname === "/api/memory") {
        const hasDb = await ensureSyncedDb(forceRefresh);
        if (!hasDb) {
          sendJson(
            res,
            200,
            { compactedSummary: "", recentMemory: [], activeRules: [], proposedRules: [] },
            corsOrigin,
          );
          return;
        }
        const db = new AgentDatabase(serveDbPath, { readOnly: true });
        try {
          sendJson(
            res,
            200,
            {
              selfImproveMode: config.memory.selfImproveMode,
              compactedSummary: db.getCompactedMemorySummary(),
              recentMemory: db.listMemoryEntries({ includeCompacted: false, limit: 15 }),
              activeRules: db.listLearnedRules("active", 50),
              proposedRules: db.listLearnedRules("proposed", 50),
            },
            corsOrigin,
          );
        } finally {
          db.close();
        }
        return;
      }

      if (req.method === "GET" && pathname === "/api/runs") {
        const hasDb = await ensureSyncedDb(forceRefresh);
        if (!hasDb) {
          sendJson(res, 200, { runs: [] }, corsOrigin);
          return;
        }
        const db = new AgentDatabase(serveDbPath, { readOnly: true });
        try {
          sendJson(res, 200, { runs: db.listRuns(30) }, corsOrigin);
        } finally {
          db.close();
        }
        return;
      }

      if (req.method === "GET" && pathname.startsWith("/api/runs/")) {
        const runId = decodeURIComponent(pathname.slice("/api/runs/".length));
        const hasDb = await ensureSyncedDb(forceRefresh);
        if (!hasDb) {
          sendJson(res, 404, { error: "No database initialized yet" }, corsOrigin);
          return;
        }
        const db = new AgentDatabase(serveDbPath, { readOnly: true });
        try {
          const run = db.getRun(runId);
          if (!run) {
            sendJson(res, 404, { error: `Run "${runId}" not found` }, corsOrigin);
            return;
          }
          const items = db.queryItems({ runId: run.runId });
          sendJson(res, 200, { run, items }, corsOrigin);
        } finally {
          db.close();
        }
        return;
      }

      // --- Write Routes: On-Demand Run Trigger & Concurrency-Safe Annotations ---
      if (req.method === "POST" && pathname === "/trigger") {
        if (!viewer.canEdit) {
          sendJson(res, 403, { error: "Forbidden: editor or admin role required" }, corsOrigin);
          return;
        }
        if (storage.kind === "none") {
          const message = "Run now needs shared trigger storage. Run liftoff run directly on the runner.";
          if (req.headers.accept?.includes("application/json")) {
            sendJson(res, 409, { queued: false, error: message }, corsOrigin);
          } else {
            redirect(res, "/?flash=" + encodeURIComponent(message));
          }
          return;
        }
        const triggerReq: PipelineTriggerRequest = {
          requestId: `trig-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
          requestedAt: new Date().toISOString(),
          requestedBy: viewer.email,
          handled: false,
        };
        await storage.putObject(
          STORAGE_KEYS.pipelineTrigger,
          JSON.stringify(triggerReq, null, 2),
          { contentType: "application/json" },
        );
        await recordTeamActivity(storage, config, {
          actorEmail: viewer.email,
          kind: "run_triggered",
          summary: "Triggered an immediate team run",
        });
        if (req.headers.accept?.includes("application/json")) {
          sendJson(res, 202, { queued: true, trigger: triggerReq }, corsOrigin);
        } else {
          redirect(res, "/?flash=Run+trigger+queued+for+runner");
        }
        return;
      }

      if (req.method === "POST" && pathname === "/pause") {
        if (!viewer.isAdmin) {
          sendJson(res, 403, { error: "Forbidden: operator admin email required" }, corsOrigin);
          return;
        }
        const rawBody = await readRequestBody(req);
        const params = new URLSearchParams(rawBody);
        const desiredPaused = params.get("paused") !== "false";
        const updated = setAgentPausedState(config.repoDir, desiredPaused, {
          cwd: config.repoDir,
          applyCloud: false,
        });
        config.paused = updated.paused;
        if (req.headers.accept?.includes("application/json")) {
          sendJson(res, 200, updated, corsOrigin);
        } else {
          redirect(
            res,
            `/?flash=${encodeURIComponent(
              updated.paused
                ? `Paused ${config.name} (scheduled runs skipped until resumed).`
                : `Resumed ${config.name}.`,
            )}`,
          );
        }
        return;
      }

      if (req.method === "POST" && pathname === "/agents/action") {
        if (!viewer.isAdmin) {
          sendJson(res, 403, { error: "Forbidden: operator admin email required" }, corsOrigin);
          return;
        }
        const params = new URLSearchParams(await readRequestBody(req));
        const action = (params.get("action") ?? "").trim();
        try {
          let flash = "Updated agent settings.";
          if (action === "add") {
            const name = (params.get("agent_name") ?? "").trim();
            const cli = ((params.get("cli") ?? "claude").trim() || "claude") as CliProvider;
            const schedule = (params.get("schedule") ?? "Weekdays at 8:30am").trim();
            const shareHost = params.get("share_host") === "true";
            const added = addFleetAgent({
              name,
              cli,
              schedule,
              shareHostFromDir: shareHost ? config.repoDir : undefined,
            });
            const updatedFleet = listFleetAgents({ cwd: config.repoDir, includeCwd: true });
            const alertHost = updatedFleet.costReport.hostCapacityAssessments.find(
              (h) => h.status !== "healthy",
            );
            const capWarning = alertHost ? ` | Safety Check: ${alertHost.summary}` : "";
            flash = `Created new agent "${added.name}" (${added.destDir})${
              added.sharedHostSummary ? ` - ${added.sharedHostSummary}` : ""
            }${capWarning}`;
          } else if (action === "link-peer") {
            const peerSlug = (params.get("peer_slug") ?? "").trim();
            const peerUrl = (params.get("peer_url") ?? "").trim();
            const peerPlatform = (params.get("peer_platform") ?? "remote").trim();
            const peer = upsertPeerAgent(config.repoDir, {
              slug: peerSlug || "remote-peer",
              name: peerSlug || "Remote Peer Agent",
              url: peerUrl,
              platform: peerPlatform,
            });
            const connCfg = loadConnectorsConfig(config.repoDir);
            if (!connCfg.sources.some((s) => s.type === "agent-peer" && s.peerUrl === peer.url)) {
              connCfg.sources.push({
                id: `peer-${peer.slug}`,
                type: "agent-peer",
                peerUrl: peer.url,
                onlyActionRequired: false,
              });
              saveConnectorsConfig(config.repoDir, connCfg);
            }
            flash = `Linked cross-cloud peer agent "${peer.slug}" (${peer.platform} @ ${peer.url})! Share AGENT_MESH_SECRET on both instances.`;
          } else if (action === "unlink-peer") {
            const peerSlug = (params.get("peer_slug") ?? "").trim();
            removePeerAgent(config.repoDir, peerSlug);
            const connCfg = loadConnectorsConfig(config.repoDir);
            connCfg.sources = connCfg.sources.filter((s) => s.id !== `peer-${peerSlug}`);
            saveConnectorsConfig(config.repoDir, connCfg);
            flash = `Unlinked peer agent "${peerSlug}".`;
          } else if (action === "pause" || action === "resume") {
            const targetSlug = (params.get("slug") ?? config.slug).trim();
            const resState = setAgentPausedState(targetSlug, action === "pause", {
              cwd: config.repoDir,
            });
            if (targetSlug === config.slug) {
              config.paused = resState.paused;
            }
            flash = `${resState.paused ? "Paused" : "Resumed"} ${resState.slug} (${resState.cloudActionTaken}).`;
          } else if (action === "remove") {
            const targetSlug = (params.get("slug") ?? "").trim();
            const rm = removeFleetAgent(targetSlug, {
              cwd: config.repoDir,
              decommissionCloud: false,
              purgeLocal: false,
            });
            flash = `Removed "${rm.slug}" from your active fleet list.`;
          } else if (action === "add-role") {
            const roleName = (params.get("role_name") ?? "").trim();
            const cli = ((params.get("cli") ?? "inherit").trim() || "inherit") as RoleCliSetting;
            const instructions = (params.get("instructions") ?? "").trim();
            const addedRole = addTeamRole(config.repoDir, {
              roleName,
              cli,
              instructions: instructions || undefined,
            });
            flash = `Added specialist sub-agent "${addedRole.roleName}"!`;
          } else if (action === "pause-role" || action === "resume-role") {
            const roleName = (params.get("role_name") ?? "").trim();
            setTeamRolePaused(config.repoDir, roleName, action === "pause-role");
            flash = `${action === "pause-role" ? "Paused" : "Resumed"} sub-agent "${roleName}".`;
          } else if (action === "remove-role") {
            const roleName = (params.get("role_name") ?? "").trim();
            removeTeamRole(config.repoDir, roleName);
            flash = `Removed sub-agent "${roleName}".`;
          } else if (action === "save-failover-chain") {
            const fallbackChainRaw = (params.get("fallback_chain") ?? "").trim();
            const rawPolicy = (params.get("quota_policy") ?? "automatic").trim();
            const quotaPolicy: QuotaExhaustionPolicy =
              rawPolicy === "pause" ? "pause" : "automatic";
            const saved = saveFailoverChainSettings(config.repoDir, {
              fallbackChainRaw,
              quotaPolicy,
            });
            config.fallbackTargets = saved.validatedTargets;
            config.fallbackClis = Array.from(new Set(saved.validatedTargets.map((t) => t.cli)));
            config.quotaPolicy = saved.quotaPolicy;
            const chainSummary =
              saved.validatedTargets.length > 0
                ? saved.validatedTargets.map((t) => formatAccountTarget(t)).join(" -> ")
                : "none";
            flash = `Saved failover chain (${chainSummary}) with policy="${saved.quotaPolicy}".`;
          } else if (action === "rotate-and-resume") {
            const rotated = rotateToNextFallbackAccount(config.repoDir);
            config.cli = rotated.newActive.cli;
            config.accountProfile = rotated.newActive.accountProfile;
            config.fallbackTargets = rotated.remainingChain.map((s) =>
              parseAccountCandidateTarget(s),
            );
            config.fallbackClis = Array.from(
              new Set(config.fallbackTargets.map((t) => t.cli)),
            );
            config.paused = false;
            if (storage.kind !== "none") {
              const reqTrig: PipelineTriggerRequest = {
                requestId: `trig-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
                requestedAt: new Date().toISOString(),
                requestedBy: viewer.email ?? "admin",
                handled: false,
              };
              await storage.putObject(
                STORAGE_KEYS.pipelineTrigger,
                JSON.stringify(reqTrig, null, 2),
                { contentType: "application/json" },
              );
            }
            const next = storage.kind === "none"
              ? "Run liftoff run directly on the runner."
              : "Queued an immediate run.";
            flash = `Switched from "${rotated.previousActive}" to "${formatAccountTarget(rotated.newActive)}". ${next}`;
          }
          redirect(res, `/agents?flash=${encodeURIComponent(flash)}`);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          redirect(res, `/agents?flash=${encodeURIComponent(`Note: ${msg}`)}`);
        }
        return;
      }

      // Native Claude Artifact `window.storage` persistence endpoint (personal + shared scopes)
      if (pathname === "/api/artifact-storage") {
        const shared = reqUrl.searchParams.get("shared") === "true";
        if (req.method === "GET") {
          if (reqUrl.searchParams.get("list") === "1") {
            const prefix = reqUrl.searchParams.get("prefix") ?? undefined;
            const resList = await listArtifactKvKeys(storage, config, {
              prefix,
              shared,
              viewerEmail: viewer.email,
            });
            sendJson(res, 200, resList, corsOrigin);
            return;
          }
          const key = reqUrl.searchParams.get("key") ?? "";
          const entry = await getArtifactKvEntry(storage, config, {
            key,
            shared,
            viewerEmail: viewer.email,
          });
          if (!entry) {
            sendJson(res, 404, { error: "Key not found" }, corsOrigin);
            return;
          }
          sendJson(res, 200, entry, corsOrigin);
          return;
        }
        if (req.method === "POST") {
          const parsed = JSON.parse(await readRequestBody(req)) as {
            key?: string;
            value?: string;
            shared?: boolean;
          };
          const writeShared = Boolean(parsed.shared);
          if (writeShared && !viewer.canEdit) {
            sendJson(
              res,
              403,
              { error: "Forbidden: editor or admin role required to write shared storage" },
              corsOrigin,
            );
            return;
          }
          const saved = await setArtifactKvEntry(storage, config, {
            key: String(parsed.key ?? ""),
            value: String(parsed.value ?? ""),
            shared: writeShared,
            viewerEmail: viewer.email,
          });
          sendJson(res, 200, saved, corsOrigin);
          return;
        }
        if (req.method === "DELETE") {
          if (shared && !viewer.canEdit) {
            sendJson(
              res,
              403,
              { error: "Forbidden: editor or admin role required to delete shared storage" },
              corsOrigin,
            );
            return;
          }
          const key = reqUrl.searchParams.get("key") ?? "";
          const deleted = await deleteArtifactKvEntry(storage, config, {
            key,
            shared,
            viewerEmail: viewer.email,
          });
          sendJson(res, 200, deleted, corsOrigin);
          return;
        }
      }

      if (req.method === "GET" && pathname === "/api/team") {
        const playbook = await loadSharedPlaybook(storage, config);
        const sharedArtifact = await loadSharedArtifactState(storage, config);
        sendJson(
          res,
          200,
          {
            viewer,
            members: teamState.members,
            activity: teamState.activity,
            playbook: {
              activeVersionId: playbook.activeVersionId,
              content: playbook.content,
              versionsCount: playbook.versions.length,
            },
            sharedView: {
              activeVersionId: sharedArtifact.activeVersionId,
              hasCustomView: Boolean(sharedArtifact.active),
              versionsCount: sharedArtifact.versions.length,
            },
          },
          corsOrigin,
        );
        return;
      }

      if (req.method === "POST" && pathname === "/team/trust-dial") {
        if (!viewer.canEdit) {
          sendJson(res, 403, { error: "Forbidden: editor or admin role required" }, corsOrigin);
          return;
        }
        const rawBody = await readRequestBody(req);
        const isJsonBody = (req.headers["content-type"] ?? "").toLowerCase().includes("application/json");
        const jsonBody = isJsonBody && rawBody.trim() ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
        const params = isJsonBody ? new URLSearchParams() : new URLSearchParams(rawBody);

        const action = String(params.get("action") ?? jsonBody.action ?? "set_stage").trim();
        const writeDbPath =
          fs.existsSync(localAgentDbPath) || !isEphemeralServeDb ? localAgentDbPath : serveDbPath;
        fs.mkdirSync(path.dirname(writeDbPath), { recursive: true });

        try {
          if (action === "review_item") {
            const runId = String(params.get("run_id") ?? jsonBody.runId ?? "").trim();
            const itemId = String(params.get("item_id") ?? jsonBody.itemId ?? "").trim();
            const verdictRaw = String(params.get("verdict") ?? jsonBody.verdict ?? "").trim();
            const note = String(params.get("note") ?? jsonBody.note ?? "").trim() || undefined;
            if (!isValidTrustReviewVerdict(verdictRaw)) {
              throw new Error(`Invalid review verdict "${verdictRaw}". Expected "match" or "mismatch".`);
            }
            const updated = recordTrustItemReview({
              repoDir: config.repoDir,
              dbPath: writeDbPath,
              runId,
              itemId,
              verdict: verdictRaw,
              reviewerEmail: viewer.email,
              note,
            });
            if (serveDbPath !== writeDbPath && fs.existsSync(serveDbPath)) {
              recordTrustItemReview({
                repoDir: config.repoDir,
                dbPath: serveDbPath,
                runId,
                itemId,
                verdict: verdictRaw,
                reviewerEmail: viewer.email,
                note,
              });
            }
            await recordTeamActivity(storage, config, {
              kind: "playbook_edit",
              actorEmail: viewer.email,
              summary: `Recorded Trust Dial ${verdictRaw} review on item ${itemId}`,
            });
            redirect(
              res,
              `/team?flash=${encodeURIComponent(
                `Recorded "${verdictRaw}" review for ${itemId}. ${updated.plainEnglishStatus}`,
              )}`,
            );
            return;
          }

          const stageRaw = String(params.get("stage") ?? jsonBody.stage ?? "").trim().toLowerCase();
          if (!isValidTrustDialStage(stageRaw)) {
            throw new Error(`Invalid trust stage "${stageRaw}". Expected "shadow", "approval", or "autopilot".`);
          }
          const updated = await setSharedTrustDialStage(storage, {
            repoDir: config.repoDir,
            dbPath: writeDbPath,
            stage: stageRaw,
            actorEmail: viewer.email,
          });
          if (serveDbPath !== writeDbPath && fs.existsSync(serveDbPath)) {
            setTrustDialStage({
              repoDir: config.repoDir,
              dbPath: serveDbPath,
              stage: stageRaw,
              actorEmail: viewer.email,
              persistConfigEnv: false,
            });
          }
          await recordTeamActivity(storage, config, {
            kind: "playbook_edit",
            actorEmail: viewer.email,
            summary: `Switched Trust Graduation Dial to ${updated.stageLabel}`,
          });
          redirect(
            res,
            `/team?flash=${encodeURIComponent(`Switched Trust Graduation Dial to ${updated.stageLabel}.`)}`,
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          redirect(res, `/team?flash=${encodeURIComponent(`Note: ${msg}`)}`);
        }
        return;
      }

      if (req.method === "POST" && pathname === "/team/share-link") {
        if (!viewer.canEdit) {
          sendJson(res, 403, { error: "Forbidden: editor or admin role required" }, corsOrigin);
          return;
        }
        const rawBody = await readRequestBody(req);
        const isJsonBody = (req.headers["content-type"] ?? "").toLowerCase().includes("application/json");
        const jsonBody = isJsonBody && rawBody.trim() ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
        const params = isJsonBody ? new URLSearchParams() : new URLSearchParams(rawBody);

        const action = String(params.get("action") ?? jsonBody.action ?? "create").trim();
        const writeDbPath =
          fs.existsSync(localAgentDbPath) || !isEphemeralServeDb ? localAgentDbPath : serveDbPath;
        fs.mkdirSync(path.dirname(writeDbPath), { recursive: true });

        try {
          if (action === "revoke") {
            const shareId = String(params.get("share_id") ?? jsonBody.shareId ?? "").trim();
            const revokedPrimary = revokeClientShareLink({
              dbPath: writeDbPath,
              shareId,
              actorEmail: viewer.email,
            });
            const revokedServe =
              serveDbPath !== writeDbPath && fs.existsSync(serveDbPath)
                ? revokeClientShareLink({
                    dbPath: serveDbPath,
                    shareId,
                    actorEmail: viewer.email,
                  })
                : false;
            if (!revokedPrimary && !revokedServe) {
              throw new Error(`Client share link "${shareId}" not found or already revoked.`);
            }
            await recordTeamActivity(storage, config, {
              kind: "member_invite",
              actorEmail: viewer.email,
              summary: `Revoked client-safe share link (${shareId})`,
            });
            redirect(
              res,
              `/team?flash=${encodeURIComponent(`Revoked client share link ${shareId}.`)}`,
            );
            return;
          }

          const clientScope = String(params.get("client_scope") ?? jsonBody.clientScope ?? "").trim();
          const clientDisplayName =
            String(params.get("client_display_name") ?? jsonBody.clientDisplayName ?? "").trim() ||
            undefined;
          const ttlDaysRaw = Number.parseInt(
            String(params.get("ttl_days") ?? jsonBody.ttlDays ?? "7"),
            10,
          );
          const issued = issueClientShareLink({
            dbPath: writeDbPath,
            baseUrl: inferredBaseUrl,
            clientScope,
            clientDisplayName,
            ttlDays: Number.isFinite(ttlDaysRaw) ? ttlDaysRaw : 7,
            actorEmail: viewer.email,
          });
          if (serveDbPath !== writeDbPath && fs.existsSync(serveDbPath)) {
            const mirrorDb = new AgentDatabase(serveDbPath);
            try {
              const cur = mirrorDb.getState<ClientShareLinkRecord[]>(CLIENT_SHARE_LINKS_STATE_KEY) ?? [];
              mirrorDb.setState(CLIENT_SHARE_LINKS_STATE_KEY, [
                issued.record,
                ...(Array.isArray(cur) ? cur.filter((r) => r.shareId !== issued.record.shareId) : []),
              ]);
            } finally {
              mirrorDb.close();
            }
          }
          await recordTeamActivity(storage, config, {
            kind: "member_invite",
            actorEmail: viewer.email,
            summary: `Issued scoped client share link for "${issued.record.clientDisplayName}" (${issued.record.shareId})`,
          });
          redirect(
            res,
            `/team?flash=${encodeURIComponent(
              `Created scoped client link for ${issued.record.clientDisplayName}: ${issued.shareUrl}`,
            )}`,
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          redirect(res, `/team?flash=${encodeURIComponent(`Note: ${msg}`)}`);
        }
        return;
      }

      if (req.method === "POST" && pathname === "/team/members") {
        if (!viewer.isAdmin) {
          sendJson(res, 403, { error: "Forbidden: owner/admin role required to manage members" }, corsOrigin);
          return;
        }
        const params = new URLSearchParams(await readRequestBody(req));
        const action = (params.get("action") ?? "invite").trim();
        try {
          if (action === "remove") {
            const email = (params.get("email") ?? "").trim();
            await removeTeamMember(storage, config, email, viewer.email);
            redirect(res, `/team?flash=${encodeURIComponent(`Removed ${email} from the team workspace.`)}`);
            return;
          }
          const email = (params.get("email") ?? "").trim();
          const displayName = (params.get("display_name") ?? "").trim();
          const roleRaw = (params.get("role") ?? "editor").trim();
          const role: TeamMemberRole =
            roleRaw === "admin" || roleRaw === "viewer" ? roleRaw : "editor";
          const { member } = await upsertTeamMember(storage, config, {
            email,
            displayName,
            role,
            actorEmail: viewer.email,
          });
          // Best-effort auto-grant on GCP IAP if configured & gcloud present
          try {
            shareCloudUiAccess(config.repoDir, member.email, false);
          } catch {
            // Non-GCP or local environment: multiplayer role saved cleanly in storage
          }
          redirect(
            res,
            `/team?flash=${encodeURIComponent(
              `Invited ${member.displayName} (${member.email}) as ${member.role.toUpperCase()}!`,
            )}`,
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          redirect(res, `/team?flash=${encodeURIComponent(`Note: ${msg}`)}`);
        }
        return;
      }

      if (req.method === "POST" && pathname === "/team/playbook") {
        if (!viewer.canEdit) {
          sendJson(res, 403, { error: "Forbidden: editor or admin role required" }, corsOrigin);
          return;
        }
        const params = new URLSearchParams(await readRequestBody(req));
        const action = (params.get("action") ?? "save").trim();
        try {
          if (action === "restore") {
            const versionId = (params.get("version_id") ?? "").trim();
            const ver = await restoreSharedPlaybookVersion(storage, config, versionId, viewer.email);
            redirect(
              res,
              `/team?flash=${encodeURIComponent(`Restored Shared Playbook to v${ver.versionNumber}!`)}`,
            );
            return;
          }
          const content = params.get("content") ?? "";
          const changeNote = params.get("change_note") ?? "";
          const ver = await saveSharedPlaybookVersion(storage, config, {
            content,
            changeNote,
            authorEmail: viewer.email,
          });
          redirect(
            res,
            `/team?flash=${encodeURIComponent(
              `Saved Shared Playbook v${ver.versionNumber}: active for your whole team & next AI run!`,
            )}`,
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          redirect(res, `/team?flash=${encodeURIComponent(`Note: ${msg}`)}`);
        }
        return;
      }

      if (req.method === "POST" && pathname === "/team/view") {
        if (!viewer.canEdit) {
          sendJson(res, 403, { error: "Forbidden: editor or admin role required" }, corsOrigin);
          return;
        }
        const params = new URLSearchParams(await readRequestBody(req));
        const action = (params.get("action") ?? "preset").trim();
        try {
          if (action === "reset") {
            await resetToStandardDashboardView(storage, config, viewer.email);
            redirect(res, `/team?flash=${encodeURIComponent("Switched back to Standard Table Dashboard.")}`);
            return;
          }
          if (action === "restore") {
            const versionId = (params.get("version_id") ?? "").trim();
            const ver = await restoreSharedArtifactVersion(storage, config, versionId, viewer.email);
            redirect(
              res,
              `/team?flash=${encodeURIComponent(`Restored Shared View v${ver.versionNumber}!`)}`,
            );
            return;
          }
          if (action === "preset") {
            const presetId = (params.get("preset_id") ?? "").trim();
            const preset = SHARED_VIEW_PRESETS[presetId];
            if (!preset) throw new Error(`Unknown view preset "${presetId}"`);
            const ver = await saveSharedArtifactVersion(storage, config, {
              kind: preset.kind,
              code: preset.code,
              summary: `Switched to "${preset.label}"`,
              authorEmail: viewer.email,
            });
            redirect(
              res,
              `/?flash=${encodeURIComponent(
                `Switched everyone's shared view to "${preset.label}" (v${ver.versionNumber})!`,
              )}`,
            );
            return;
          }
          if (action === "ai-remix") {
            const prompt = (params.get("prompt") ?? "").trim();
            const resRemix = await remixSharedViewWithAi({
              storage,
              config,
              executor: new ProcessSubscriptionCliExecutor(),
              prompt,
              actorEmail: viewer.email,
            });
            redirect(
              res,
              `${resRemix.status === "applied" ? "/" : "/team"}?flash=${encodeURIComponent(resRemix.message)}`,
            );
            return;
          }
          redirect(res, "/team");
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          redirect(res, `/team?flash=${encodeURIComponent(`Note: ${msg}`)}`);
        }
        return;
      }

      if (req.method === "POST" && pathname === "/annotations") {
        if (!viewer.canEdit) {
          sendJson(res, 403, { error: "Forbidden: editor or admin role required" }, corsOrigin);
          return;
        }
        const rawBody = await readRequestBody(req);
        const contentType = req.headers["content-type"] ?? "";
        const fields: Record<string, string> = {};
        if (contentType.includes("application/json")) {
          const parsed = JSON.parse(rawBody) as Record<string, unknown>;
          for (const [k, v] of Object.entries(parsed)) {
            if (v !== undefined && v !== null) fields[k] = String(v);
          }
        } else {
          const params = new URLSearchParams(rawBody);
          params.forEach((v, k) => {
            fields[k] = v;
          });
        }

        const targetKindRaw = fields.target_kind ?? "item";
        const targetKind: AnnotationRecord["targetKind"] =
          targetKindRaw === "run" || targetKindRaw === "config" || targetKindRaw === "rule"
            ? targetKindRaw
            : "item";
        const targetId = scrubSecrets((fields.target_id ?? "").trim());
        const formKind = scrubSecrets((fields.form_kind ?? "note").trim());
        const note = scrubSecrets((fields.note ?? "").trim());

        const payload: Record<string, unknown> = {};
        if (fields.priority) payload.priority = fields.priority;
        if (fields.action_required === "true") payload.actionRequired = true;
        if (fields.action_required === "false") payload.actionRequired = false;
        if (fields.owner) payload.owner = scrubSecrets(fields.owner.trim());
        if (fields.status) payload.status = scrubSecrets(fields.status.trim());

        const ann: AnnotationRecord = {
          id: `ann-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,
          createdAt: new Date().toISOString(),
          authorEmail: viewer.email,
          targetKind,
          targetId,
          formKind,
          note,
          payload: scrubJsonValue(payload),
        };

        // 1. Durable append-only write to object storage guarantees zero lost edits
        if (storage.kind !== "none") {
          await storage.putObject(
            `${STORAGE_KEYS.annotationsPrefix}/${ann.id}.json`,
            JSON.stringify(ann, null, 2),
            { contentType: "application/json" },
          );
        }

        // 2. Immediately reflect annotation in local read replica if present
        if (fs.existsSync(serveDbPath)) {
          const db = new AgentDatabase(serveDbPath);
          try {
            db.upsertAnnotation(ann);
          } finally {
            db.close();
          }
        }

        const activitySummary =
          ann.formKind === "item_override"
            ? `${ann.payload.owner ? `Assigned ${ann.targetId} to ${String(ann.payload.owner)}` : `Updated ${ann.targetId}`}${
                ann.note ? ` - "${ann.note.slice(0, 80)}"` : ""
              }`
            : ann.formKind === "manual_rule"
              ? `Taught team rule: "${ann.note.slice(0, 90)}"`
              : ann.formKind === "rule_decision"
                ? `${ann.payload.status === "active" ? "Approved" : "Dismissed"} proposed rule ${ann.targetId}`
                : `Added note on ${ann.targetKind}:${ann.targetId}`;
        await recordTeamActivity(storage, config, {
          actorEmail: viewer.email,
          kind:
            ann.formKind === "item_override" && ann.payload.owner
              ? "assignment"
              : ann.formKind === "rule_decision"
                ? "rule_approved"
                : "override",
          summary: activitySummary,
          targetId: ann.targetId,
        });

        if (contentType.includes("application/json")) {
          sendJson(res, 201, { annotation: ann }, corsOrigin);
        } else {
          const rawRedirectTarget = (fields.redirect_to ?? "").replace(/[\r\n]+/g, "").trim();
          const redirectTarget = /^\/(?!\/|\\)/.test(rawRedirectTarget) ? rawRedirectTarget : "/";
          const sep = redirectTarget.includes("?") ? "&" : "?";
          redirect(res, `${redirectTarget}${sep}flash=Saved+annotation`);
        }
        return;
      }

      // --- HTML Dashboard Routes ---
      const flashMessage = reqUrl.searchParams.get("flash") ?? undefined;
      const hasDb = await ensureSyncedDb(forceRefresh);

      if (req.method === "GET" && pathname === "/operations") {
        const view = reqUrl.searchParams.get("view");
        const daemon = opts.daemonSchedule?.();
        const data = await readOperations(config, storage, [localAgentDbPath, serveDbPath], await readPipelineStatus(), {
          admin: viewer.isAdmin, fullHistory: view === "runs" || view === "usage", paused: daemon?.live.paused,
        });
        res.setHeader("Cache-Control", "private, no-store");
        sendHtml(res, 200, renderOperations(config.name, viewer, data, reqUrl.searchParams.get("view"), flashMessage));
        return;
      }

      if (req.method === "GET" && pathname === "/") {
        const pipelineStatus = await readPipelineStatus();
        const forceNativeView = reqUrl.searchParams.get("native") === "1";
        const chromeless = reqUrl.searchParams.get("chromeless") === "1";
        const customArtifact = !forceNativeView
          ? await resolveActiveCustomArtifact(storage, config)
          : null;

        if (!hasDb) {
          if (customArtifact) {
            sendHtml(
              res,
              200,
              renderHostedArtifactPage({
                artifact: customArtifact,
                agentName: config.name,
                viewer,
                runs: [],
                items: [],
                annotations: [],
                pipelineStatus,
                chromeless,
              }),
              chromeless,
            );
            return;
          }
          sendHtml(
            res,
            200,
            renderOverviewPage({
              agentName: config.name,
              viewer,
              runs: [],
              items: [],
              annotations: [],
              teamActivity: teamState.activity,
              paused: config.paused,
              costSummary: estimateAgentInfraCost(config.repoDir),
              pipelineStatus,
              flashMessage,
            }),
          );
          return;
        }
        const db = new AgentDatabase(serveDbPath, { readOnly: true });
        try {
          const runs = db.listRuns(30);
          const wantedRunId = reqUrl.searchParams.get("run") ?? undefined;
          const activeRun = db.getRun(wantedRunId) ?? runs[0];
          const items = activeRun ? db.queryItems({ runId: activeRun.runId }) : [];
          const annotations = db.listAnnotations(undefined, undefined, 15);

          if (customArtifact) {
            sendHtml(
              res,
              200,
              renderHostedArtifactPage({
                artifact: customArtifact,
                agentName: config.name,
                viewer,
                runs,
                activeRun,
                items,
                annotations,
                pipelineStatus,
                chromeless,
              }),
              chromeless,
            );
            return;
          }

          const proposedRulesCount = db.listLearnedRules("proposed", 50).length;
          sendHtml(
            res,
            200,
            renderOverviewPage({
              agentName: config.name,
              viewer,
              runs,
              activeRun,
              items,
              annotations,
              teamActivity: teamState.activity,
              paused: config.paused,
              costSummary: estimateAgentInfraCost(config.repoDir),
              proposedRulesCount,
              pipelineStatus,
              flashMessage,
            }),
          );
        } finally {
          db.close();
        }
        return;
      }

      if (req.method === "GET" && pathname === "/team") {
        await ensureSyncedDb(forceRefresh);
        const playbook = await loadSharedPlaybook(storage, config);
        const sharedArtifact = await loadSharedArtifactState(storage, config);
        const dbTarget = fs.existsSync(localAgentDbPath) ? localAgentDbPath : serveDbPath;
        const trustDial = await loadSharedTrustDialState({
          repoDir: config.repoDir, dbPath: dbTarget, storage, trustMode: config.trustMode,
        });
        const mergedLinksById = new Map<string, ClientShareLinkRecord>();
        for (const cand of [serveDbPath, localAgentDbPath]) {
          if (!fs.existsSync(cand)) continue;
          for (const rec of listClientShareLinks(cand)) {
            const prev = mergedLinksById.get(rec.shareId);
            if (!prev) {
              mergedLinksById.set(rec.shareId, rec);
            } else if (rec.revokedAt && !prev.revokedAt) {
              mergedLinksById.set(rec.shareId, rec);
            }
          }
        }
        sendHtml(
          res,
          200,
          renderTeamMultiplayerPage({
            agentName: config.name,
            viewer,
            members: teamState.members,
            activity: teamState.activity,
            playbook,
            sharedArtifact,
            trustDial,
            clientShareLinks: [...mergedLinksById.values()],
            flashMessage,
          }),
        );
        return;
      }

      if (req.method === "GET" && pathname === "/api/org-guardrails") {
        const dbTarget = fs.existsSync(localAgentDbPath)
          ? localAgentDbPath
          : fs.existsSync(serveDbPath)
            ? serveDbPath
            : undefined;
        const ledger = loadOrgGuardrailLedger(config.repoDir, { dbPathOverride: dbTarget });
        sendJson(res, 200, ledger, corsOrigin);
        return;
      }

      if (req.method === "GET" && pathname === "/agents") {
        const fleet = listFleetAgents({ cwd: config.repoDir, includeCwd: true });
        const current = fleet.agents.find(a => fs.realpathSync(a.repoDir) === fs.realpathSync(config.repoDir));
        const status = await readPipelineStatus();
        if (current && status && !status.preview) {
          const { runtime } = current;
          runtime.delivery = status.delivery?.status;
          if (storage.kind === "gcs" || storage.kind === "s3") {
            runtime.location = "Hosted";
            const last = Date.parse(status.finishedAt || status.updatedAt);
            if (status.state === "completed") runtime.lastSuccess = status.finishedAt;
            if (!current.paused) {
              const stale = !Number.isFinite(last) || Date.now() - last >
                (status.state === "running" ? 900_000 : config.watchdog.maxStaleHours * 3_600_000);
              runtime.state = stale ? "Stale" : status.state === "running" ? "Running" :
                status.state === "completed" ? "Last run completed" : status.state === "failed" ? "Failed" :
                status.state === "held" ? "Held" : "Status unknown";
            }
          }
        }
        const teamSpec = loadTeamSpec(config.repoDir);
        const peers = loadPeersConfig(config.repoDir).peers;
        const continuationCheckpoint = await loadContinuationCheckpoint({ storage });
        const dbTarget = fs.existsSync(localAgentDbPath)
          ? localAgentDbPath
          : fs.existsSync(serveDbPath)
            ? serveDbPath
            : undefined;
        const guardrailLedger = loadOrgGuardrailLedger(config.repoDir, { dbPathOverride: dbTarget });
        sendHtml(
          res,
          200,
          renderAgentsAndCostPage({
            agentName: config.name,
            currentSlug: config.slug,
            viewer,
            fleetAgents: fleet.agents,
            costReport: fleet.costReport,
            teamSpec,
            peers,
            activeAccountLabel: formatAccountTarget({
              cli: config.cli,
              accountProfile: config.accountProfile,
            }),
            fallbackChainLabels: config.fallbackTargets.map((t) => formatAccountTarget(t)),
            quotaPolicy: config.quotaPolicy,
            continuationCheckpoint,
            guardrailLedger,
            flashMessage,
          }),
        );
        return;
      }

      const previewMatch = pathname.match(/^\/actions\/([^/]+)\/preview$/);
      if (req.method === "GET" && previewMatch) {
        const lookupId = decodeURIComponent(previewMatch[1] ?? "").trim();
        const twin =
          (fs.existsSync(serveDbPath) ? getDraftStagingTwinByActionOrId(serveDbPath, lookupId) : undefined) ??
          (fs.existsSync(localAgentDbPath)
            ? getDraftStagingTwinByActionOrId(localAgentDbPath, lookupId)
            : undefined);
        if (!twin) {
          sendHtml(res, 404, "<h1>Draft Preview Not Found</h1>");
          return;
        }
        let actionStatus = "pending";
        for (const candidateDb of [serveDbPath, localAgentDbPath]) {
          if (!fs.existsSync(candidateDb)) continue;
          try {
            const rdb = new AgentDatabase(candidateDb, { readOnly: true });
            try {
              const act = rdb.getStagedAction(twin.actionId);
              if (act) {
                actionStatus = act.status;
                break;
              }
            } finally {
              rdb.close();
            }
          } catch {
            // ignore
          }
        }
        if (storage.kind !== "none") {
          const decObj = await storage.getObject(
            `${STORAGE_KEYS.actionDecisionsPrefix}/${twin.actionId}.json`,
          );
          if (decObj) {
            try {
              const parsed = JSON.parse(decObj.data.toString("utf8")) as StagedActionRecord;
              if (parsed.status) actionStatus = parsed.status;
            } catch {
              // ignore
            }
          }
        }
        sendHtml(
          res,
          200,
          renderStagingTwinVisualPreviewHtml({
            twin,
            actionStatus,
            canEdit: viewer.canEdit,
          }),
        );
        return;
      }

      if (req.method === "GET" && pathname === "/actions") {
        let wdState: string | undefined;
        if (storage.kind !== "none") {
          const wdObj = await storage.getObject(STORAGE_KEYS.watchdogStatus);
          if (wdObj) {
            try {
              wdState = (JSON.parse(wdObj.data.toString("utf8")) as WatchdogStatusReport).state;
            } catch {
              // ignore
            }
          }
        }
        const hasLocalDb = fs.existsSync(localAgentDbPath);
        if (!hasDb && !hasLocalDb) {
          sendHtml(
            res,
            200,
            renderActionQueuePage({
              agentName: config.name,
              viewer,
              actionQueueEnabled: config.actionQueue.enabled,
              actions: [],
              watchdogState: wdState,
              flashMessage,
            }),
          );
          return;
        }
        const byId = new Map<string, StagedActionRecord>();
        for (const candidateDb of [localAgentDbPath, serveDbPath]) {
          if (!fs.existsSync(candidateDb)) continue;
          try {
            const db = new AgentDatabase(candidateDb, { readOnly: true });
            try {
              for (const a of db.listStagedActions({ limit: 60 })) {
                byId.set(a.id, a);
              }
            } finally {
              db.close();
            }
          } catch {
            // ignore
          }
        }
        if (storage.kind !== "none") {
          const actionKeys = await storage.listObjects(`${STORAGE_KEYS.actionDecisionsPrefix}/`);
          for (const key of actionKeys) {
            if (!key.endsWith(".json")) continue;
            const rawObj = await storage.getObject(key);
            if (!rawObj) continue;
            try {
              const parsed = JSON.parse(rawObj.data.toString("utf8")) as StagedActionRecord;
              if (parsed.id) byId.set(parsed.id, parsed);
            } catch {
              // ignore
            }
          }
        }
        sendHtml(
          res,
          200,
          renderActionQueuePage({
            agentName: config.name,
            viewer,
            actionQueueEnabled: config.actionQueue.enabled,
            actions: [...byId.values()],
            watchdogState: wdState,
            flashMessage,
          }),
        );
        return;
      }

      if (req.method === "GET" && pathname === "/memory") {
        if (!hasDb) {
          sendHtml(
            res,
            200,
            renderMemoryPage({
              agentName: config.name,
              viewer,
              selfImproveMode: config.memory.selfImproveMode,
              compactedSummary: "",
              recentMemory: [],
              proposedRules: [],
              activeRules: [],
              flashMessage,
            }),
          );
          return;
        }
        const db = new AgentDatabase(serveDbPath, { readOnly: true });
        try {
          sendHtml(
            res,
            200,
            renderMemoryPage({
              agentName: config.name,
              viewer,
              selfImproveMode: config.memory.selfImproveMode,
              compactedSummary: db.getCompactedMemorySummary(),
              recentMemory: db.listMemoryEntries({ includeCompacted: false, limit: 15 }),
              proposedRules: db.listLearnedRules("proposed", 50),
              activeRules: db.listLearnedRules("active", 50),
              flashMessage,
            }),
          );
        } finally {
          db.close();
        }
        return;
      }

      if (req.method === "GET" && pathname === "/items") {
        if (!hasDb) {
          sendHtml(
            res,
            200,
            renderItemsExplorerPage({
              agentName: config.name,
              viewer,
              items: [],
              filters: { query: "", priority: "", actionOnly: false, source: "" },
            }),
          );
          return;
        }
        const db = new AgentDatabase(serveDbPath, { readOnly: true });
        try {
          const wantedRunId = reqUrl.searchParams.get("run") ?? undefined;
          const activeRun = db.getRun(wantedRunId);
          const filters = {
            query: reqUrl.searchParams.get("q") ?? "",
            priority: reqUrl.searchParams.get("priority") ?? "",
            actionOnly: reqUrl.searchParams.get("action_only") === "1",
            assignedToMe: reqUrl.searchParams.get("mine") === "1",
            source: reqUrl.searchParams.get("source") ?? "",
          };
          const rawItems = activeRun
            ? db.queryItems({
                runId: activeRun.runId,
                query: filters.query,
                priority: filters.priority,
                actionOnly: filters.actionOnly,
                source: filters.source,
              })
            : [];
          const items = filters.assignedToMe
            ? rawItems.filter((i) =>
                (i.owner || "").toLowerCase().includes(viewer.email.toLowerCase()),
              )
            : rawItems;

          if (reqUrl.searchParams.get("format") === "csv") {
            const csv = formatItemsCsv(items);
            res.writeHead(200, {
              "Content-Type": "text/csv; charset=utf-8",
              "Content-Disposition": `attachment; filename="${config.slug}-items-${activeRun?.runId ?? "latest"}.csv"`,
            });
            res.end(csv);
            return;
          }

          sendHtml(
            res,
            200,
            renderItemsExplorerPage({
              agentName: config.name,
              viewer,
              activeRun,
              items,
              filters,
            }),
          );
        } finally {
          db.close();
        }
        return;
      }

      if (req.method === "GET" && pathname.startsWith("/items/")) {
        const itemId = decodeURIComponent(pathname.slice("/items/".length));
        if (!hasDb) {
          sendHtml(res, 404, "<h1>Not Found</h1>");
          return;
        }
        const db = new AgentDatabase(serveDbPath, { readOnly: true });
        try {
          const wantedRunId = reqUrl.searchParams.get("run") ?? undefined;
          const activeRun = db.getRun(wantedRunId);
          const history = db.getItemHistory(itemId, 15);
          const item =
            (activeRun
              ? history.find((h) => h.runId === activeRun.runId)
              : undefined) ?? history[0];
          if (!item) {
            sendHtml(res, 404, "<h1>Item Not Found</h1>");
            return;
          }
          const annotations = db.listAnnotations("item", itemId, 25);
          sendHtml(
            res,
            200,
            renderItemDetailPage({
              agentName: config.name,
              viewer,
              item,
              history,
              annotations,
              teamMembers: teamState.members,
              flashMessage,
            }),
          );
        } finally {
          db.close();
        }
        return;
      }

      sendJson(res, 404, { error: "Not found" }, corsOrigin);
    } catch (err) {
      if (err instanceof RequestPayloadTooLargeError) {
        sendJson(res, 413, { error: err.message });
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { error: scrubSecrets(msg) });
    }
  });

  server.headersTimeout = 15_000;
  server.requestTimeout = 60_000;
  server.keepAliveTimeout = 5_000;

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.once("close", () => localChecks?.close());
    server.listen(listenPort, listenHost, () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : listenPort;
  if (!enableLocalSetupWizard && config.ui.enabled && addr && typeof addr === "object") {
    recordControl(config.dataDir, "dashboardListener", isLoopbackRemoteAddress(addr.address) ? "loopback" : "other");
    recordControl(config.dataDir, "dashboardAuthMode", config.ui.authMode);
    recordControl(config.dataDir, "dashboardAdminList", config.ui.adminEmails.size ? "configured" : "empty");
  }

  return {
    server,
    port: actualPort,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections?.();
        server.close((err) => {
          if (isEphemeralServeDb) {
            for (const suffix of ["", "-wal", "-shm"]) {
              try {
                fs.rmSync(`${serveDbPath}${suffix}`, { force: true });
              } catch {
                // Best-effort ephemeral DB cleanup
              }
            }
          }
          if (err) reject(err);
          else resolve();
        });
      }),
  };
}
