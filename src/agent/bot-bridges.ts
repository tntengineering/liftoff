import { execFileSync } from "node:child_process";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type AccountCandidateTarget,
  formatAccountTarget,
  parseAccountCandidateTarget,
} from "../cli-runner/accounts.ts";
import {
  type AgentConfig,
  type CliProvider,
  normalizeEmail,
  parseEnvFileContent,
  type QuotaExhaustionPolicy,
} from "../config.ts";
import { assertNotInEmergencyLockdown } from "../security/defense-layers.ts";
import { assertSafeExternalUrl } from "../security/network-guard.ts";
import { scrubJsonValue, scrubSecrets } from "../security/redact.ts";
import { loadUnlockedVaultSecrets } from "../security/vault.ts";
import {
  verifyInboundWebhookSignature,
  type WebhookVerificationResult,
} from "../security/webhook-verify.ts";
import {
  authenticateRequest,
  type TeamMemberRole,
  type ViewerContext,
} from "../server/auth.ts";
import {
  loadTeamMultiplayerState,
  recordTeamActivity,
  resolveViewerWithMultiplayerRole,
  type TeamMultiplayerState,
} from "../server/multiplayer.ts";
import { STORAGE_KEYS, type StorageAdapter } from "../storage/adapter.ts";
import { AgentDatabase, type StagedActionRecord } from "../storage/db.ts";
import { decideAndExecuteStagedAction } from "./action-queue.ts";
import {
  assertReadOnlySqlQuery,
  connectorsConfigPath,
  enableMcpPreset,
} from "./connectors.ts";
import {
  type ContinuationCheckpoint,
  loadContinuationCheckpoint,
} from "./continuation.ts";
import { executeInboundReply, parseNaturalReplyIntent } from "./reply-router.ts";

export type BotBridgeProvider = "claude-duet" | "dots" | "openbot";

export type BotBridgeAction =
  | "snapshot"
  | "memory"
  | "vpc_sql_query"
  | "approve_action"
  | "dismiss_action"
  | "reply";

export interface BotBridgeConnectorFile {
  useSampleSignalsWhenEmpty?: boolean;
  sources: Array<Record<string, unknown>>;
  notifications: Array<Record<string, unknown>>;
  mcpServers?: string[];
  [key: string]: unknown;
}

export interface BotBridgeFailoverStatus {
  activeTarget: string;
  fallbackChain: string[];
  quotaPolicy: QuotaExhaustionPolicy;
  crossVendorReady: boolean;
  recommendedCrossVendorChain: string[];
  unfinishedCheckpoint: ContinuationCheckpoint | null;
}

export interface ConfigureBotBridgeOptions {
  targetUrl?: string;
  secretEnvVar?: string;
  webhookSecret?: string;
  onlyWhenActionRequired?: boolean;
}

export interface ConfigureBotBridgeResult {
  provider: BotBridgeProvider;
  label: string;
  mcpJsonPath: string;
  connectorsFilePath: string;
  secretsFilePath?: string;
  endpointPath: `/api/bridges/${BotBridgeProvider}`;
  requiredSecretEnvVars: string[];
  inboundSourceId: string;
  outboundSinkId?: string;
  failover: BotBridgeFailoverStatus;
}

export interface TeamActionRbacVerdict {
  allowed: boolean;
  statusCode: 200 | 403;
  actorEmail: string;
  role: TeamMemberRole;
  hasConfiguredTeamRoster: boolean;
  error?: string;
}

export interface BotBridgeAuthResult {
  valid: boolean;
  statusCode: 200 | 401;
  scheme: WebhookVerificationResult["scheme"] | "ui-auth";
  authenticatedViewer?: ViewerContext;
  reason?: string;
}

const TEMPLATE_PLACEHOLDER_ADMIN_EMAIL = "you@example.com";

const FORBIDDEN_TEAM_RBAC_MESSAGE =
  "Forbidden: editor or admin role in /team required to approve or dismiss staged actions";

export function normalizeBotBridgeProvider(raw: string): BotBridgeProvider | null {
  const clean = raw.trim().toLowerCase();
  if (clean === "claude-duet" || clean === "duet" || clean === "anthropic-duet") {
    return "claude-duet";
  }
  if (clean === "dots" || clean === "openai-dots") {
    return "dots";
  }
  if (clean === "openbot" || clean === "open-bot" || clean === "open.bot") {
    return "openbot";
  }
  return null;
}

function readConnectorFileRaw(repoDir: string): BotBridgeConnectorFile {
  const filePath = connectorsConfigPath(repoDir);
  if (!fs.existsSync(filePath)) {
    return {
      useSampleSignalsWhenEmpty: true,
      sources: [],
      notifications: [],
      mcpServers: [],
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<BotBridgeConnectorFile>;
    return {
      ...parsed,
      useSampleSignalsWhenEmpty: parsed.useSampleSignalsWhenEmpty ?? true,
      sources: Array.isArray(parsed.sources) ? parsed.sources : [],
      notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
      mcpServers: Array.isArray(parsed.mcpServers) ? parsed.mcpServers : [],
    };
  } catch {
    return {
      useSampleSignalsWhenEmpty: true,
      sources: [],
      notifications: [],
      mcpServers: [],
    };
  }
}

function writeConnectorFileRaw(repoDir: string, cfg: BotBridgeConnectorFile): string {
  const filePath = connectorsConfigPath(repoDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(cfg, null, 2)}\n`, "utf8");
  return filePath;
}

function saveSecretKeyMode0600(repoDir: string, entries: Record<string, string>): string {
  const secretsPath = path.join(repoDir, ".secrets.env");
  let content = fs.existsSync(secretsPath) ? fs.readFileSync(secretsPath, "utf8") : "";
  for (const [key, rawVal] of Object.entries(entries)) {
    const cleanVal = rawVal.trim().replace(/[\r\n"]/g, "");
    if (!cleanVal) continue;
    const line = `${key}="${cleanVal}"`;
    const re = new RegExp(`^#?\\s*${key}=.*$`, "m");
    content = re.test(content)
      ? content.replace(re, line)
      : `${content.trimEnd()}${content.trim() ? "\n" : ""}${line}\n`;
  }
  fs.writeFileSync(secretsPath, content, { encoding: "utf8", mode: 0o600 });
  try {
    fs.chmodSync(secretsPath, 0o600);
  } catch {
    // Non-POSIX filesystems ignore mode bits
  }
  return secretsPath;
}

export function resolveBotBridgeFailoverStatus(
  config: Pick<AgentConfig, "cli" | "accountProfile" | "fallbackTargets" | "quotaPolicy">,
  unfinishedCheckpoint: ContinuationCheckpoint | null = null,
): BotBridgeFailoverStatus {
  const activeTarget = formatAccountTarget({
    cli: config.cli,
    accountProfile: config.accountProfile,
  });
  const fallbackChain = config.fallbackTargets.map((t) => formatAccountTarget(t));
  const distinctClis = new Set<string>([
    config.cli,
    ...config.fallbackTargets.map((t) => t.cli),
  ]);
  const recommendedCrossVendorChain = (["claude", "codex", "gemini"] as const).filter(
    (c) => c !== config.cli,
  );
  return {
    activeTarget,
    fallbackChain,
    quotaPolicy: config.quotaPolicy,
    crossVendorReady: distinctClis.size >= 2,
    recommendedCrossVendorChain,
    unfinishedCheckpoint,
  };
}

function inspectRepoFailoverSettings(repoDir: string): BotBridgeFailoverStatus {
  const cfgPath = path.join(repoDir, "agent.config.env");
  const exPath = path.join(repoDir, "agent.config.env.example");
  const raw = fs.existsSync(cfgPath)
    ? fs.readFileSync(cfgPath, "utf8")
    : fs.existsSync(exPath)
      ? fs.readFileSync(exPath, "utf8")
      : "";
  const map = parseEnvFileContent(raw);

  let primaryCli: CliProvider = "claude";
  let primaryProfile: string | undefined;
  if (map.AGENT_CLI?.trim()) {
    try {
      const parsed = parseAccountCandidateTarget(map.AGENT_CLI);
      primaryCli = parsed.cli;
      primaryProfile = parsed.accountProfile;
    } catch {
      primaryCli = "claude";
    }
  }
  if (map.AGENT_ACCOUNT_PROFILE?.trim()) {
    primaryProfile = map.AGENT_ACCOUNT_PROFILE.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
  }

  const fallbackTargets: AccountCandidateTarget[] = [];
  for (const part of (map.AGENT_FALLBACK_CLIS ?? "").split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    try {
      fallbackTargets.push(parseAccountCandidateTarget(trimmed));
    } catch {
      // Skip invalid candidate
    }
  }

  const rawPolicy = map.AGENT_QUOTA_POLICY?.trim().toLowerCase();
  const quotaPolicy: QuotaExhaustionPolicy =
    rawPolicy === "pause" || rawPolicy === "pause-and-advise" ? "pause" : "automatic";

  return resolveBotBridgeFailoverStatus({
    cli: primaryCli,
    accountProfile: primaryProfile,
    fallbackTargets,
    quotaPolicy,
  });
}

/**
 * Configures bidirectional Claude Duet (`claude-duet`) or OpenAI Dots (`dots`) integration:
 * 1. Enables the `.mcp.json` preset in `workspaceDir` (`enableMcpPreset`).
 * 2. Registers an inbound signed webhook source (`id: provider`) and optional outbound signed
 *    webhook sink (`id: "${provider}-outbound"`) directly in `agent/connectors.json`.
 * 3. Reports cross-vendor failover readiness (`claude` <-> `codex` <-> `gemini`).
 */
export function configureBotBridge(
  repoDir: string,
  workspaceDir: string,
  provider: BotBridgeProvider,
  opts?: ConfigureBotBridgeOptions,
): ConfigureBotBridgeResult {
  const normalized = normalizeBotBridgeProvider(provider);
  if (!normalized) {
    throw new Error(`Unsupported bot bridge provider "${String(provider)}". Expected "claude-duet", "dots", or "openbot".`);
  }

  const { mcpJsonPath, preset } = enableMcpPreset(repoDir, workspaceDir, normalized);
  const secretEnvVar = opts?.secretEnvVar?.trim() || "REPLY_WEBHOOK_SECRET";
  const providerSpecificEnv =
    normalized === "claude-duet"
      ? "CLAUDE_DUET_WEBHOOK_SECRET"
      : normalized === "dots"
        ? "OPENAI_DOTS_WEBHOOK_SECRET"
        : "OPENBOT_WEBHOOK_SECRET";

  const connFile = readConnectorFileRaw(repoDir);
  const mcpSet = new Set(connFile.mcpServers ?? []);
  mcpSet.add(normalized);
  connFile.mcpServers = [...mcpSet];

  const inboundSource: Record<string, unknown> = {
    id: normalized,
    type: "inbound-webhook",
    enabled: true,
    webhookSourceId: normalized,
    secretEnvVar,
  };
  const existingSrcIdx = connFile.sources.findIndex(
    (s) => String(s.id ?? "") === normalized,
  );
  if (existingSrcIdx >= 0) {
    connFile.sources[existingSrcIdx] = {
      ...connFile.sources[existingSrcIdx],
      ...inboundSource,
    };
  } else {
    connFile.sources.push(inboundSource);
  }

  let outboundSinkId: string | undefined;
  if (opts?.targetUrl?.trim()) {
    const safeTarget = assertSafeExternalUrl(opts.targetUrl.trim());
    outboundSinkId = `${normalized}-outbound`;
    const outboundSink: Record<string, unknown> = {
      id: outboundSinkId,
      type: "webhook",
      enabled: true,
      url: safeTarget.toString(),
      hmacSecretEnvVar: secretEnvVar,
      bridgeClient: normalized,
      onlyWhenActionRequired: opts.onlyWhenActionRequired ?? false,
    };
    const existingSinkIdx = connFile.notifications.findIndex(
      (n) => String(n.id ?? "") === outboundSinkId,
    );
    if (existingSinkIdx >= 0) {
      connFile.notifications[existingSinkIdx] = {
        ...connFile.notifications[existingSinkIdx],
        ...outboundSink,
      };
    } else {
      connFile.notifications.push(outboundSink);
    }
  }

  const connectorsFilePath = writeConnectorFileRaw(repoDir, connFile);

  let secretsFilePath: string | undefined;
  if (opts?.webhookSecret?.trim()) {
    secretsFilePath = saveSecretKeyMode0600(repoDir, {
      [secretEnvVar]: opts.webhookSecret,
      [providerSpecificEnv]: opts.webhookSecret,
    });
  }

  return {
    provider: normalized,
    label: preset.label,
    mcpJsonPath,
    connectorsFilePath,
    secretsFilePath,
    endpointPath: `/api/bridges/${normalized}`,
    requiredSecretEnvVars: [providerSpecificEnv, secretEnvVar],
    inboundSourceId: normalized,
    outboundSinkId,
    failover: inspectRepoFailoverStatusWithDb(repoDir),
  };
}

function inspectRepoFailoverStatusWithDb(repoDir: string): BotBridgeFailoverStatus {
  const base = inspectRepoFailoverSettings(repoDir);
  const dbPath = path.join(repoDir, ".agent-data", "agent.db");
  if (!fs.existsSync(dbPath)) {
    return base;
  }
  try {
    const db = new AgentDatabase(dbPath, { readOnly: true });
    try {
      const cp = db.getState<ContinuationCheckpoint>("continuation:active_checkpoint");
      return {
        ...base,
        unfinishedCheckpoint: cp && cp.interruptedRunId ? cp : null,
      };
    } finally {
      db.close();
    }
  } catch {
    return base;
  }
}

/**
 * Placeholder-safe `/team` RBAC evaluation for webhook and bridge action approvals:
 * - Ignores template default `"you@example.com"` from `agent.config.env.example`.
 * - Always rejects (`403`) any `"viewer"` member in `/team`.
 * - When a real `/team` roster or real `UI_ADMIN_EMAILS` exists, requires a non-empty `actorEmail`
 *   whose resolved role is `"admin"` or `"editor"`.
 */
export async function evaluateTeamActionRbac(opts: {
  config: AgentConfig;
  storage: StorageAdapter;
  actorEmail?: string;
  teamState?: TeamMultiplayerState;
}): Promise<TeamActionRbacVerdict> {
  const loadedState =
    opts.teamState ?? (await loadTeamMultiplayerState(opts.storage, opts.config));

  const realAdminEmails = [...opts.config.ui.adminEmails]
    .map((e) => e.toLowerCase())
    .filter((e) => e !== TEMPLATE_PLACEHOLDER_ADMIN_EMAIL);

  const realMembers = loadedState.members.filter(
    (m) => m.email.toLowerCase() !== TEMPLATE_PLACEHOLDER_ADMIN_EMAIL,
  );

  const hasConfiguredTeamRoster = realAdminEmails.length > 0 || realMembers.length > 0;
  const rawActor = (opts.actorEmail ?? "").trim();
  const normalizedActor = rawActor ? normalizeEmail(rawActor) : undefined;
  const lookupKey = normalizedActor ?? rawActor.toLowerCase();

  // 1. Always block explicit "viewer" members in /team regardless of roster mode
  const explicitMember = lookupKey
    ? realMembers.find((m) => m.email.toLowerCase() === lookupKey)
    : undefined;
  if (
    explicitMember &&
    explicitMember.role === "viewer" &&
    !realAdminEmails.includes(explicitMember.email.toLowerCase())
  ) {
    return {
      allowed: false,
      statusCode: 403,
      actorEmail: explicitMember.email,
      role: "viewer",
      hasConfiguredTeamRoster,
      error: FORBIDDEN_TEAM_RBAC_MESSAGE,
    };
  }

  // 2. When a real /team roster is configured, require a listed admin or editor email
  if (hasConfiguredTeamRoster) {
    if (!normalizedActor) {
      return {
        allowed: false,
        statusCode: 403,
        actorEmail: rawActor,
        role: "viewer",
        hasConfiguredTeamRoster: true,
        error: FORBIDDEN_TEAM_RBAC_MESSAGE,
      };
    }

    const isConfiguredAdmin = realAdminEmails.includes(normalizedActor);
    const isListedMember = realMembers.some((m) => m.email.toLowerCase() === normalizedActor);
    if (!isConfiguredAdmin && !isListedMember) {
      return {
        allowed: false,
        statusCode: 403,
        actorEmail: normalizedActor,
        role: "viewer",
        hasConfiguredTeamRoster: true,
        error: FORBIDDEN_TEAM_RBAC_MESSAGE,
      };
    }

    const baseViewer: ViewerContext = {
      email: normalizedActor,
      role: isConfiguredAdmin ? "admin" : "viewer",
      isAdmin: isConfiguredAdmin,
      canEdit: isConfiguredAdmin,
      via: "token",
    };
    const filteredState: TeamMultiplayerState = {
      ...loadedState,
      members: realMembers,
    };
    const resolved = resolveViewerWithMultiplayerRole(baseViewer, filteredState);
    if (!resolved.canEdit || (resolved.role !== "admin" && resolved.role !== "editor")) {
      return {
        allowed: false,
        statusCode: 403,
        actorEmail: normalizedActor,
        role: resolved.role,
        hasConfiguredTeamRoster: true,
        error: FORBIDDEN_TEAM_RBAC_MESSAGE,
      };
    }

    return {
      allowed: true,
      statusCode: 200,
      actorEmail: normalizedActor,
      role: resolved.role,
      hasConfiguredTeamRoster: true,
    };
  }

  // 3. Single-operator mode (no real /team roster configured and caller is not a viewer)
  return {
    allowed: true,
    statusCode: 200,
    actorEmail: normalizedActor ?? (rawActor || "operator@local"),
    role: "admin",
    hasConfiguredTeamRoster: false,
  };
}

export function resolveBotBridgeSecrets(
  provider: BotBridgeProvider,
  repoDir?: string,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const vaultSecrets = repoDir ? loadUnlockedVaultSecrets(repoDir) : {};
  const fileSecrets =
    repoDir && fs.existsSync(path.join(repoDir, ".secrets.env"))
      ? parseEnvFileContent(fs.readFileSync(path.join(repoDir, ".secrets.env"), "utf8"))
      : {};
  const fileEnv =
    repoDir && fs.existsSync(path.join(repoDir, ".env"))
      ? parseEnvFileContent(fs.readFileSync(path.join(repoDir, ".env"), "utf8"))
      : {};

  const keys =
    provider === "claude-duet"
      ? [
          "CLAUDE_DUET_WEBHOOK_SECRET",
          "REPLY_WEBHOOK_SECRET",
          "INBOUND_WEBHOOK_SECRET",
        ]
      : provider === "dots"
        ? [
            "OPENAI_DOTS_WEBHOOK_SECRET",
            "REPLY_WEBHOOK_SECRET",
            "INBOUND_WEBHOOK_SECRET",
          ]
        : [
            "OPENBOT_WEBHOOK_SECRET",
            "REPLY_WEBHOOK_SECRET",
            "INBOUND_WEBHOOK_SECRET",
          ];

  const unique: string[] = [];
  for (const k of keys) {
    const val = (env[k] ?? vaultSecrets[k] ?? fileSecrets[k] ?? fileEnv[k] ?? "").trim();
    if (val && !unique.includes(val)) {
      unique.push(val);
    }
  }
  return unique;
}

function hasExplicitWebhookSignatureHeader(headers: http.IncomingHttpHeaders): boolean {
  const sigHeaderNames = new Set([
    "x-liftoff-signature",
    "x-hub-signature-256",
    "x-webhook-signature",
    "x-clay-signature",
    "x-slack-signature",
    "stripe-signature",
    "x-webhook-secret",
    "x-clay-webhook-secret",
  ]);
  for (const [k, v] of Object.entries(headers)) {
    if (sigHeaderNames.has(k.toLowerCase()) && v !== undefined && String(v).trim() !== "") {
      return true;
    }
  }
  return false;
}

/**
 * Verifies inbound HTTP requests to `/api/bridges/claude-duet` and `/api/bridges/dots`:
 * - For `POST`, verifies HMAC signature against exact `rawBody`.
 * - For `GET`, verifies HMAC signature against exact canonical `"${reqUrl.pathname}${reqUrl.search}"`.
 * - Also accepts internal callers authenticated via `UI_AUTH_TOKEN`, IAP, or Cloudflare Access
 *   (never unauthenticated `local-dev` fallback) when no invalid webhook signature header was sent.
 */
export function verifyBotBridgeHttpRequest(opts: {
  provider: BotBridgeProvider;
  method: string;
  pathnameAndSearch: string;
  rawBody?: string;
  headers: http.IncomingHttpHeaders;
  config: AgentConfig;
  req?: http.IncomingMessage;
  env?: NodeJS.ProcessEnv;
  nowEpochSeconds?: number;
  toleranceSeconds?: number;
}): BotBridgeAuthResult {
  const canonicalBody =
    opts.method.toUpperCase() === "GET"
      ? opts.pathnameAndSearch
      : (opts.rawBody ?? "");

  const secrets = resolveBotBridgeSecrets(opts.provider, opts.config.repoDir, opts.env);
  let lastVerification: WebhookVerificationResult | undefined;

  for (const secret of secrets) {
    const res = verifyInboundWebhookSignature({
      rawBody: canonicalBody,
      headers: opts.headers,
      secret,
      nowEpochSeconds: opts.nowEpochSeconds,
      toleranceSeconds: opts.toleranceSeconds ?? 300,
    });
    if (res.valid) {
      return {
        valid: true,
        statusCode: 200,
        scheme: res.scheme,
      };
    }
    lastVerification = res;
  }

  // Allow authenticated UI_AUTH_TOKEN / explicit IAP / explicit Cloudflare Access callers only when UI is enabled and no failing webhook signature header was supplied
  if (
    opts.config.ui.enabled === true &&
    !hasExplicitWebhookSignatureHeader(opts.headers) &&
    opts.req
  ) {
    const viewer = authenticateRequest(opts.req, opts.config.ui);
    const trustedUiAuth =
      viewer !== null &&
      (viewer.via === "token" ||
        (viewer.via === "iap" && opts.config.ui.authMode === "iap") ||
        (viewer.via === "cloudflare-access" && opts.config.ui.authMode === "cloudflare-access"));
    if (trustedUiAuth) {
      return {
        valid: true,
        statusCode: 200,
        scheme: "ui-auth",
        authenticatedViewer: viewer,
      };
    }
  }

  if (secrets.length === 0) {
    return {
      valid: false,
      statusCode: 401,
      scheme: "unverified",
      reason:
        opts.provider === "claude-duet"
          ? "Webhook secret not configured (set CLAUDE_DUET_WEBHOOK_SECRET or REPLY_WEBHOOK_SECRET)."
          : opts.provider === "dots"
            ? "Webhook secret not configured (set OPENAI_DOTS_WEBHOOK_SECRET or REPLY_WEBHOOK_SECRET)."
            : "Webhook secret not configured (set OPENBOT_WEBHOOK_SECRET or REPLY_WEBHOOK_SECRET).",
    };
  }

  return {
    valid: false,
    statusCode: 401,
    scheme: lastVerification?.scheme ?? "unverified",
    reason: lastVerification?.reason ?? "Bot bridge HMAC signature verification failed.",
  };
}

function isPrivateNetworkAllowed(config: AgentConfig): boolean {
  const envVal = (process.env.ALLOW_PRIVATE_NETWORK_SOURCES ?? "").trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(envVal)) {
    return true;
  }
  const cfgPath = path.join(config.repoDir, "agent.config.env");
  if (fs.existsSync(cfgPath)) {
    const parsed = parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"));
    const fromFile = (parsed.ALLOW_PRIVATE_NETWORK_SOURCES ?? "").trim().toLowerCase();
    if (["1", "true", "yes", "on"].includes(fromFile)) {
      return true;
    }
  }
  return false;
}

function executeReadOnlyBridgeSql(opts: {
  config: AgentConfig;
  dbPath: string;
  rawSql: string;
  sourceId?: string;
}): { engine: string; sourceId: string; rows: Array<Record<string, unknown>> } {
  const safeQuery = assertReadOnlySqlQuery(opts.rawSql);
  const requestedSource = (opts.sourceId ?? "").trim();

  if (
    !requestedSource ||
    requestedSource === "agent.db" ||
    requestedSource === "local" ||
    requestedSource === "sqlite"
  ) {
    if (!fs.existsSync(opts.dbPath)) {
      const initDb = new AgentDatabase(opts.dbPath);
      initDb.close();
    }
    const roDb = new DatabaseSync(opts.dbPath, { readOnly: true });
    try {
      const rawRows = roDb.prepare(safeQuery).all() as Array<Record<string, unknown>>;
      return {
        engine: "sqlite",
        sourceId: "agent.db",
        rows: scrubJsonValue(rawRows.slice(0, 100)),
      };
    } finally {
      roDb.close();
    }
  }

  const connFile = readConnectorFileRaw(opts.config.repoDir);
  const matched = connFile.sources.find(
    (s) =>
      s.enabled !== false &&
      s.type === "sql-poll" &&
      String(s.id ?? "") === requestedSource,
  );
  if (!matched) {
    throw new Error(
      `Read-only SQL source "${requestedSource}" is not configured in agent/connectors.json.`,
    );
  }

  const engine = String(matched.engine ?? "sqlite").toLowerCase();
  if (engine === "sqlite") {
    const sqlitePathRaw =
      typeof matched.sqlitePath === "string" && matched.sqlitePath.trim()
        ? matched.sqlitePath.trim()
        : (
            process.env[
              typeof matched.connectionEnvVar === "string"
                ? matched.connectionEnvVar
                : "SQLITE_READONLY_PATH"
            ] ?? ""
          ).trim();
    if (!sqlitePathRaw) {
      throw new Error(`SQL source "${requestedSource}" is missing sqlitePath.`);
    }
    const resolvedPath = path.isAbsolute(sqlitePathRaw)
      ? sqlitePathRaw
      : path.resolve(opts.config.repoDir, sqlitePathRaw);
    const roDb = new DatabaseSync(resolvedPath, { readOnly: true });
    try {
      const rawRows = roDb.prepare(safeQuery).all() as Array<Record<string, unknown>>;
      return {
        engine: "sqlite",
        sourceId: requestedSource,
        rows: scrubJsonValue(rawRows.slice(0, 100)),
      };
    } finally {
      roDb.close();
    }
  }

  if (!isPrivateNetworkAllowed(opts.config)) {
    throw new Error(
      `Private VPC SQL access for source "${requestedSource}" requires ALLOW_PRIVATE_NETWORK_SOURCES=true.`,
    );
  }

  if (engine === "postgres") {
    const envVar =
      typeof matched.connectionEnvVar === "string" && matched.connectionEnvVar.trim()
        ? matched.connectionEnvVar.trim()
        : "POSTGRES_READONLY_URL";
    const connUrl = (process.env[envVar] ?? "").trim();
    if (!connUrl) {
      throw new Error(`VPC SQL source "${requestedSource}" requires ${envVar} to be configured.`);
    }
    const wrapped = `SELECT COALESCE(json_agg(t), '[]'::json) FROM (SELECT * FROM (${safeQuery}) sub LIMIT 100) t`;
    let out: string;
    try {
      out = execFileSync(
        "psql",
        [connUrl, "-X", "-q", "-t", "-A", "-v", "ON_ERROR_STOP=1", "-c", wrapped],
        {
          encoding: "utf8",
          timeout: 20_000,
          env: { ...process.env, PGOPTIONS: "-c default_transaction_read_only=on" },
        },
      ).trim();
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const sanitized = connUrl ? rawMsg.split(connUrl).join("[REDACTED_DB_URL]") : rawMsg;
      throw new Error(scrubSecrets(sanitized));
    }
    const parsedRows = out ? (JSON.parse(out) as Array<Record<string, unknown>>) : [];
    return {
      engine: "postgres",
      sourceId: requestedSource,
      rows: scrubJsonValue(parsedRows.slice(0, 100)),
    };
  }

  if (engine === "mysql") {
    const envVar =
      typeof matched.connectionEnvVar === "string" && matched.connectionEnvVar.trim()
        ? matched.connectionEnvVar.trim()
        : "MYSQL_READONLY_URL";
    const connUrl = (process.env[envVar] ?? "").trim();
    if (!connUrl) {
      throw new Error(`VPC SQL source "${requestedSource}" requires ${envVar} to be configured.`);
    }
    let out: string;
    try {
      out = execFileSync(
        "mysql",
        [
          connUrl,
          "--batch",
          "--raw",
          "--default-character-set=utf8mb4",
          "-e",
          `SET SESSION transaction_read_only = 1; SELECT * FROM (${safeQuery}) sub LIMIT 100`,
        ],
        { encoding: "utf8", timeout: 20_000 },
      );
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const sanitized = connUrl ? rawMsg.split(connUrl).join("[REDACTED_DB_URL]") : rawMsg;
      throw new Error(scrubSecrets(sanitized));
    }
    const lines = out.split(/\r?\n/).filter(Boolean);
    let parsedRows: Array<Record<string, unknown>> = [];
    if (lines.length >= 2) {
      const cols = (lines[0] ?? "").split("\t");
      parsedRows = lines.slice(1, 101).map((ln) => {
        const vals = ln.split("\t");
        return Object.fromEntries(cols.map((c, idx) => [c, vals[idx] ?? ""]));
      });
    }
    return {
      engine: "mysql",
      sourceId: requestedSource,
      rows: scrubJsonValue(parsedRows),
    };
  }

  throw new Error(`Unsupported SQL engine "${engine}" on source "${requestedSource}".`);
}

async function overlayStorageActionDecisions(
  dbPath: string,
  storage: StorageAdapter,
): Promise<void> {
  if (storage.kind === "none") {
    return;
  }
  const actionKeys = await storage.listObjects(`${STORAGE_KEYS.actionDecisionsPrefix}/`);
  if (actionKeys.length === 0) {
    return;
  }
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new AgentDatabase(dbPath);
  try {
    for (const key of actionKeys) {
      if (!key.endsWith(".json")) continue;
      const rawObj = await storage.getObject(key);
      if (!rawObj) continue;
      try {
        const parsed = JSON.parse(rawObj.data.toString("utf8")) as StagedActionRecord;
        if (parsed.id && parsed.runId && parsed.status) {
          db.upsertStagedAction(parsed);
        }
      } catch {
        // Ignore malformed action record
      }
    }
  } finally {
    db.close();
  }
}

function appendBridgeAudit(
  dbPath: string,
  input: {
    eventType: string;
    actor: string;
    summary: string;
    metadata: Record<string, unknown>;
  },
): void {
  const db = new AgentDatabase(dbPath);
  try {
    db.appendSecurityAuditEvent({
      eventType: input.eventType,
      actor: input.actor,
      summary: input.summary,
      metadata: input.metadata,
    });
  } finally {
    db.close();
  }
}

/**
 * Executes a verified Claude Duet or OpenAI Dots bridge operation:
 * - `"snapshot"` / `"memory"`: Scrubbed SQLite briefing + staged `/actions` + cross-vendor failover state.
 * - `"vpc_sql_query"`: Strictly read-only `SELECT`/`WITH` query (max 100 rows, scrubbed).
 * - `"approve_action"` / `"dismiss_action"` / `"reply"`: Enforces placeholder-safe `/team` RBAC,
 *   executes the decision, and logs to both `security_audit_log` and `/team` activity.
 */
export async function handleBotBridgeOperation(opts: {
  provider: BotBridgeProvider;
  config: AgentConfig;
  dbPath: string;
  storage: StorageAdapter;
  action?: string;
  body?: Record<string, unknown>;
  queryParams?: URLSearchParams;
  authenticatedViewer?: ViewerContext;
}): Promise<{ statusCode: number; payload: Record<string, unknown> }> {
  const body = opts.body ?? {};
  const rawAction = (
    opts.action ??
    (typeof body.action === "string" ? body.action : undefined) ??
    opts.queryParams?.get("action") ??
    "snapshot"
  )
    .trim()
    .toLowerCase();

  const limitParam = Number.parseInt(
    String(body.limit ?? opts.queryParams?.get("limit") ?? "25"),
    10,
  );
  const itemLimit = Number.isFinite(limitParam) ? Math.max(1, Math.min(100, limitParam)) : 25;

  if (rawAction === "snapshot" || rawAction === "memory") {
    await overlayStorageActionDecisions(opts.dbPath, opts.storage);
    const db = new AgentDatabase(opts.dbPath);
    try {
      const latestRun = db.getRun() ?? null;
      const actionRequiredItems = latestRun
        ? db.queryItems({ runId: latestRun.runId, actionOnly: true }).slice(0, itemLimit)
        : [];
      const items = latestRun
        ? db.queryItems({ runId: latestRun.runId }).slice(0, itemLimit)
        : [];
      const compactedMemory = db.getCompactedMemorySummary();
      const memoryEntries = db.listMemoryEntries({ limit: 15 });
      const activeLearnedRules = db.listLearnedRules("active", 50);
      const stagedActions = db.listStagedActions({ status: "pending", limit: 50 });
      const unfinishedCheckpoint = await loadContinuationCheckpoint({
        db,
        storage: opts.storage,
      });
      const failover = resolveBotBridgeFailoverStatus(opts.config, unfinishedCheckpoint);

      return {
        statusCode: 200,
        payload: scrubJsonValue({
          ok: true,
          bridge: opts.provider,
          agent: {
            slug: opts.config.slug,
            name: opts.config.name,
            cli: opts.config.cli,
          },
          latestRun,
          actionRequiredItems,
          items,
          compactedMemory,
          memoryEntries,
          activeLearnedRules,
          stagedActions,
          failover,
          exportedAt: new Date().toISOString(),
        }),
      };
    } finally {
      db.close();
    }
  }

  if (rawAction === "vpc_sql_query" || rawAction === "sql_query") {
    const rawSql = String(
      body.sql ?? body.query ?? opts.queryParams?.get("sql") ?? opts.queryParams?.get("query") ?? "",
    ).trim();
    const sourceId =
      typeof body.sourceId === "string"
        ? body.sourceId
        : typeof body.source_id === "string"
          ? body.source_id
          : opts.queryParams?.get("source_id") ?? undefined;
    const actor =
      String(
        opts.authenticatedViewer?.email ?? body.actorEmail ?? body.actor ?? opts.provider,
      ).trim() || opts.provider;

    try {
      const sqlResult = executeReadOnlyBridgeSql({
        config: opts.config,
        dbPath: opts.dbPath,
        rawSql,
        sourceId,
      });
      appendBridgeAudit(opts.dbPath, {
        eventType: "bot_bridge_vpc_sql_query",
        actor,
        summary: `Executed read-only SQL query via ${opts.provider} bridge on ${sqlResult.sourceId} (${sqlResult.rows.length} row(s))`,
        metadata: {
          bridge: opts.provider,
          sourceId: sqlResult.sourceId,
          engine: sqlResult.engine,
          rowCount: sqlResult.rows.length,
        },
      });
      return {
        statusCode: 200,
        payload: {
          ok: true,
          bridge: opts.provider,
          engine: sqlResult.engine,
          sourceId: sqlResult.sourceId,
          rowCount: sqlResult.rows.length,
          rows: sqlResult.rows,
        },
      };
    } catch (err) {
      const cleanErr = scrubSecrets(err instanceof Error ? err.message : String(err));
      appendBridgeAudit(opts.dbPath, {
        eventType: "bot_bridge_vpc_sql_rejected",
        actor,
        summary: `Rejected SQL query via ${opts.provider} bridge: ${cleanErr.slice(0, 180)}`,
        metadata: {
          bridge: opts.provider,
          sourceId: sourceId ?? "agent.db",
          error: cleanErr.slice(0, 240),
        },
      });
      return {
        statusCode: 400,
        payload: {
          ok: false,
          bridge: opts.provider,
          error: cleanErr,
        },
      };
    }
  }

  if (
    rawAction === "approve_action" ||
    rawAction === "dismiss_action" ||
    rawAction === "reply"
  ) {
    const cfgPath = path.join(opts.config.repoDir, "agent.config.env");
    const cfgMap = fs.existsSync(cfgPath)
      ? parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"))
      : undefined;
    assertNotInEmergencyLockdown(`${opts.provider} bridge ${rawAction}`, cfgMap);

    const rawActorEmail = String(
      opts.authenticatedViewer?.email ??
        body.actorEmail ??
        body.actor_email ??
        body.actor ??
        body.authorEmail ??
        body.from ??
        "",
    ).trim();

    const replyText = String(body.text ?? body.reply ?? body.message ?? "").trim();
    const replyIntent = rawAction === "reply" ? parseNaturalReplyIntent(replyText) : undefined;
    const requiresActionRbac =
      rawAction === "approve_action" ||
      rawAction === "dismiss_action" ||
      replyIntent?.kind === "approve_action" ||
      replyIntent?.kind === "dismiss_action" ||
      rawAction === "reply";

    const rbac = requiresActionRbac
      ? await evaluateTeamActionRbac({
          config: opts.config,
          storage: opts.storage,
          actorEmail: rawActorEmail,
        })
      : {
          allowed: true,
          statusCode: 200 as const,
          actorEmail: rawActorEmail || "operator@local",
          role: "admin" as const,
          hasConfiguredTeamRoster: false,
        };

    if (!rbac.allowed) {
      appendBridgeAudit(opts.dbPath, {
        eventType: "bot_bridge_rbac_denied",
        actor: rawActorEmail || "anonymous",
        summary: `Blocked ${rawAction} on ${opts.provider} bridge for actor "${rawActorEmail || "(empty)"}" (role=${rbac.role})`,
        metadata: {
          bridge: opts.provider,
          action: rawAction,
          actorEmail: rawActorEmail,
          role: rbac.role,
        },
      });
      return {
        statusCode: 403,
        payload: {
          ok: false,
          bridge: opts.provider,
          error: rbac.error ?? FORBIDDEN_TEAM_RBAC_MESSAGE,
          role: rbac.role,
        },
      };
    }

    await overlayStorageActionDecisions(opts.dbPath, opts.storage);

    if (rawAction === "approve_action" || rawAction === "dismiss_action") {
      let actionId = String(body.actionId ?? body.action_id ?? "").trim();
      if (!actionId) {
        const db = new AgentDatabase(opts.dbPath);
        try {
          const pending = db.listStagedActions({ status: "pending", limit: 1 });
          actionId = pending[0]?.id ?? "";
        } finally {
          db.close();
        }
      }
      if (!actionId) {
        return {
          statusCode: 404,
          payload: {
            ok: false,
            bridge: opts.provider,
            error: "No pending staged actions found to decide.",
          },
        };
      }

      const decision = rawAction === "approve_action" ? "approve" : "dismiss";
      try {
        const updated = await decideAndExecuteStagedAction({
          dbPath: opts.dbPath,
          storage: opts.storage,
          actionId,
          decision,
          actorEmail: rbac.actorEmail,
          overrideTarget: typeof body.target === "string" ? body.target : undefined,
          overridePayload:
            body.payload && typeof body.payload === "object" && !Array.isArray(body.payload)
              ? (body.payload as Record<string, unknown>)
              : undefined,
        });

        await recordTeamActivity(opts.storage, opts.config, {
          actorEmail: rbac.actorEmail,
          kind: "override",
          summary: `${decision === "approve" ? "Approved" : "Dismissed"} staged action ${updated.id} via ${opts.provider} bridge`,
          targetId: updated.id,
        });

        appendBridgeAudit(opts.dbPath, {
          eventType: `bot_bridge_${rawAction}`,
          actor: rbac.actorEmail,
          summary: `${decision === "approve" ? "Approved" : "Dismissed"} staged action ${updated.id} via ${opts.provider} bridge (${updated.status})`,
          metadata: {
            bridge: opts.provider,
            actionId: updated.id,
            decision,
            status: updated.status,
            role: rbac.role,
          },
        });

        return {
          statusCode: 200,
          payload: scrubJsonValue({
            ok: updated.status !== "failed",
            bridge: opts.provider,
            actorEmail: rbac.actorEmail,
            role: rbac.role,
            action: updated,
          }),
        };
      } catch (err) {
        const cleanErr = scrubSecrets(err instanceof Error ? err.message : String(err));
        return {
          statusCode: 400,
          payload: {
            ok: false,
            bridge: opts.provider,
            error: cleanErr,
          },
        };
      }
    }

    // rawAction === "reply"
    const outcome = await executeInboundReply({
      config: opts.config,
      dbPath: opts.dbPath,
      storage: opts.storage,
      replyText,
      actor: rbac.actorEmail,
      channel: "chat",
      overrideActionTarget: typeof body.target === "string" ? body.target : undefined,
    });

    appendBridgeAudit(opts.dbPath, {
      eventType: "bot_bridge_reply",
      actor: rbac.actorEmail,
      summary: `Processed ${opts.provider} bridge reply (${outcome.intent}, ok=${outcome.ok})`,
      metadata: {
        bridge: opts.provider,
        intent: outcome.intent,
        ok: outcome.ok,
        role: rbac.role,
      },
    });

    return {
      statusCode: 200,
      payload: scrubJsonValue({
        ok: outcome.ok,
        bridge: opts.provider,
        actorEmail: rbac.actorEmail,
        role: rbac.role,
        outcome,
      }),
    };
  }

  return {
    statusCode: 400,
    payload: {
      ok: false,
      bridge: opts.provider,
      error: `Unsupported bridge action "${rawAction}". Expected one of: snapshot, memory, vpc_sql_query, approve_action, dismiss_action, reply.`,
    },
  };
}

/**
 * End-to-end HTTP request handler helper for `/api/bridges/claude-duet` and `/api/bridges/dots`
 * (`GET` and `POST`), performing HMAC verification against canonical payload + JSON body parsing.
 */
export async function handleBotBridgeHttpRequest(opts: {
  provider: BotBridgeProvider;
  req: http.IncomingMessage;
  reqUrl: URL;
  rawBody: string;
  config: AgentConfig;
  dbPath: string;
  storage: StorageAdapter;
}): Promise<{ statusCode: number; payload: Record<string, unknown> }> {
  const method = (opts.req.method ?? "GET").toUpperCase();
  const pathnameAndSearch = `${opts.reqUrl.pathname}${opts.reqUrl.search}`;

  const auth = verifyBotBridgeHttpRequest({
    provider: opts.provider,
    method,
    pathnameAndSearch,
    rawBody: opts.rawBody,
    headers: opts.req.headers,
    config: opts.config,
    req: opts.req,
  });

  if (!auth.valid) {
    return {
      statusCode: 401,
      payload: {
        ok: false,
        bridge: opts.provider,
        error: "Bot bridge signature verification failed",
        scheme: auth.scheme,
        reason: auth.reason,
      },
    };
  }

  if (method === "GET") {
    const getAction = (opts.reqUrl.searchParams.get("action") ?? "").trim().toLowerCase();
    if (
      getAction !== "" &&
      getAction !== "snapshot" &&
      getAction !== "memory" &&
      getAction !== "vpc_sql_query" &&
      getAction !== "sql_query"
    ) {
      return {
        statusCode: 405,
        payload: {
          ok: false,
          bridge: opts.provider,
          error: "Mutating bridge actions require HTTP POST.",
        },
      };
    }
  }

  let parsedBody: Record<string, unknown> = {};
  if (method === "POST" && opts.rawBody.trim()) {
    try {
      const candidate = JSON.parse(opts.rawBody) as unknown;
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
        parsedBody = candidate as Record<string, unknown>;
      } else {
        return {
          statusCode: 400,
          payload: {
            ok: false,
            bridge: opts.provider,
            error: "Expected JSON object request body.",
          },
        };
      }
    } catch {
      return {
        statusCode: 400,
        payload: {
          ok: false,
          bridge: opts.provider,
          error: "Invalid JSON request body.",
        },
      };
    }
  }

  return handleBotBridgeOperation({
    provider: opts.provider,
    config: opts.config,
    dbPath: opts.dbPath,
    storage: opts.storage,
    body: parsedBody,
    queryParams: opts.reqUrl.searchParams,
    authenticatedViewer: auth.authenticatedViewer,
  });
}
