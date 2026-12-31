import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { escapeHtml } from "../agent/report.ts";
import type { CliProvider } from "../config.ts";
import {
  registerRuntimeSecrets,
  scanForLeakedSecrets,
  scrubJsonValue,
  scrubSecrets,
} from "../security/redact.ts";
import { AgentDatabase, sha256Hex } from "../storage/db.ts";

export type ReauthTargetProvider =
  | CliProvider
  | "slack"
  | "teams"
  | "gmail"
  | "outlook"
  | "hubspot"
  | "linear"
  | "github";

export interface ReauthLinkRecord {
  sessionId: string;
  provider: string;
  accountProfile?: string;
  createdAt: string;
  expiresAt: string;
  ttlMinutes: number;
  nonceHash: string;
  status: "pending" | "completed" | "expired";
  completedAt?: string;
  completedBy?: string;
  storageLocation?: "ram_tmpfs" | "local_vault";
}

export interface IssuedReauthLink {
  sessionId: string;
  provider: string;
  accountProfile?: string;
  url: string;
  expiresAt: string;
  ttlMinutes: number;
  slackMarkdown: string;
  plainText: string;
}

const REAUTH_STATE_KEY = "reauth_links_v1";
const MAX_STORED_REAUTH_LINKS = 200;

const DEFAULT_PROVIDER_ENV_VARS: Readonly<Record<string, string>> = {
  claude: "CLAUDE_CODE_OAUTH_TOKEN",
  codex: "CODEX_SESSION_TOKEN",
  gemini: "GEMINI_OAUTH_TOKEN",
  grok: "GROK_API_KEY",
  muse: "MUSE_SESSION_TOKEN",
  glm: "GLM_CODING_PLAN_KEY",
  kimi: "KIMI_CODING_PLAN_KEY",
  ergo: "ERGO_API_KEY",
  copilot: "COPILOT_GITHUB_TOKEN",
  kiro: "KIRO_SESSION_TOKEN",
  droid: "FACTORY_API_KEY",
  hermes: "HERMES_API_KEY",
  pi: "PI_SESSION_TOKEN",
  prime: "PRIME_API_KEY",
  qwen: "QWEN_API_KEY",
  devin: "DEVIN_API_KEY",
  ollama: "OLLAMA_API_KEY",
  "openai-compat": "OPENAI_COMPAT_API_KEY",
  opencode: "OPENCODE_SESSION_TOKEN",
  agy: "AGY_SESSION_TOKEN",
  mock: "MOCK_SESSION_TOKEN",
  slack: "SLACK_READ_TOKEN",
  teams: "MS_GRAPH_ACCESS_TOKEN",
  gmail: "GMAIL_ACCESS_TOKEN",
  outlook: "MS_GRAPH_ACCESS_TOKEN",
  hubspot: "HUBSPOT_ACCESS_TOKEN",
  linear: "LINEAR_API_KEY",
  github: "GITHUB_TOKEN",
};

const OAUTH_CAPABLE_PROVIDERS = new Set([
  "slack",
  "teams",
  "gmail",
  "outlook",
  "hubspot",
  "linear",
  "github",
]);

let ephemeralFallbackReauthKey: string | undefined;

const BLOCKED_REAUTH_EXACT_ENV_VARS = new Set([
  "NODE_OPTIONS",
  "NODE_PATH",
  "NODE_EXTRA_CA_CERTS",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "LD_AUDIT",
  "LD_DEBUG",
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "PYTHONPATH",
  "PYTHONSTARTUP",
  "PERL5OPT",
  "RUBYOPT",
  "BASH_ENV",
  "ENV",
  "ZDOTDIR",
  "IFS",
  "CDPATH",
  "PROMPT_COMMAND",
  "AGENT_LOCKDOWN",
  "EMERGENCY_LOCKDOWN",
  "LIFTOFF_REAUTH_SECRET",
  "REPLY_WEBHOOK_SECRET",
  "LIFTOFF_MESH_SECRET",
  "AGENT_MESH_SECRET",
  "AGENT_REPO_DIR",
  "AGENT_DATA_DIR",
  "AGENT_WORKSPACE_DIR",
  "AGENT_ENV_FILE",
  "AGENT_BILLING_FAILSAFE",
  "AGENT_WORKSPACE_TIMEOUT_MS",
]);

const BLOCKED_REAUTH_ENV_PREFIXES: readonly string[] = [
  "DYLD_",
  "LD_",
  "ALLOW_",
  "LIFTOFF_ALLOW_",
  "AGENT_SANDBOX",
  "AGENT_WORKSPACE_",
  "AGENT_STORAGE_",
  "AGENT_CLI_",
  "AGENT_CLAUDE_",
  "AGENT_APPROVAL_",
  "AGENT_PERMISSION_",
  "AGENT_ALLOWED_",
  "UI_AUTH",
  "UI_ADMIN",
  "UI_TRUST",
  "UI_CORS",
  "UI_IAP",
  "UI_PROXY",
  "UI_LOCAL_DEV",
  "INBOUND_WEBHOOK_SECRET",
];

/**
 * Validates that a target reauthentication environment variable name is syntactically safe
 * and cannot overwrite OS dynamic-linker/runtime hooks or LiftOff security control-plane settings.
 */
export function assertSafeReauthEnvVarName(raw: string): string {
  const candidate = raw.trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(candidate)) {
    throw new Error(
      `Invalid reauthentication envVarName "${scrubSecrets(candidate)}": expected [A-Za-z_][A-Za-z0-9_]*.`,
    );
  }
  const upper = candidate.toUpperCase();
  const isProviderSettingsOverride =
    /^AGENT_[A-Z0-9_]+_(?:SETTINGS_FILE|APPROVAL_MODE|PERMISSION_MODE|ALLOWED_TOOLS|EXTRA_ARGS|ADD_DIRS)$/.test(
      upper,
    );
  if (
    BLOCKED_REAUTH_EXACT_ENV_VARS.has(upper) ||
    isProviderSettingsOverride ||
    BLOCKED_REAUTH_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))
  ) {
    throw new Error(
      `Blocked dangerous or control-plane envVarName "${candidate}" in reauthentication flow.`,
    );
  }
  return candidate;
}

function defaultEnvVarForProvider(provider: string): string {
  const normalized = provider.trim().toLowerCase();
  const mapped = DEFAULT_PROVIDER_ENV_VARS[normalized];
  if (mapped) {
    return mapped;
  }
  const cleanPrefix = normalized.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toUpperCase();
  return assertSafeReauthEnvVarName(`${cleanPrefix || "AGENT"}_SESSION_TOKEN`);
}

export function sanitizeEnvVarName(raw: string | undefined, provider: string): string {
  const candidate = raw?.trim() ?? "";
  if (!candidate) {
    return defaultEnvVarForProvider(provider);
  }
  return assertSafeReauthEnvVarName(candidate);
}

function sanitizeFilenameToken(raw: string, fallback: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, "_").replace(/^_+|_+$/g, "");
  return cleaned || fallback;
}

function timingSafeHexEqual(actual: string, expected: string): boolean {
  const bufActual = Buffer.from(actual, "utf8");
  const bufExpected = Buffer.from(expected, "utf8");
  if (bufActual.byteLength !== bufExpected.byteLength) {
    return false;
  }
  return crypto.timingSafeEqual(bufActual, bufExpected);
}

function computeReauthSignature(params: {
  signingSecret: string;
  sessionId: string;
  provider: string;
  accountProfile?: string;
  expiresAt: string;
  nonce: string;
}): string {
  const message = `${params.sessionId}:${params.provider}:${params.accountProfile ?? "default"}:${params.expiresAt}:${params.nonce}`;
  return crypto.createHmac("sha256", params.signingSecret).update(message, "utf8").digest("hex");
}

function readStoredReauthLinks(db: AgentDatabase, nowMs = Date.now()): {
  records: ReauthLinkRecord[];
  mutated: boolean;
} {
  const raw = db.getState<unknown>(REAUTH_STATE_KEY);
  const list: unknown[] = Array.isArray(raw)
    ? raw
    : raw !== null && typeof raw === "object" && Array.isArray((raw as { links?: unknown[] }).links)
      ? ((raw as { links: unknown[] }).links ?? [])
      : [];

  let mutated = false;
  const records: ReauthLinkRecord[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const sessionId = typeof obj.sessionId === "string" ? obj.sessionId : "";
    const provider = typeof obj.provider === "string" ? obj.provider : "";
    const createdAt = typeof obj.createdAt === "string" ? obj.createdAt : "";
    const expiresAt = typeof obj.expiresAt === "string" ? obj.expiresAt : "";
    const nonceHash = typeof obj.nonceHash === "string" ? obj.nonceHash : "";
    if (!sessionId || !provider || !expiresAt || !nonceHash) continue;

    let status: ReauthLinkRecord["status"] =
      obj.status === "completed" || obj.status === "expired" ? obj.status : "pending";
    const expiresMs = Date.parse(expiresAt);
    if (status === "pending" && Number.isFinite(expiresMs) && nowMs > expiresMs) {
      status = "expired";
      mutated = true;
    }

    records.push({
      sessionId,
      provider,
      accountProfile: typeof obj.accountProfile === "string" && obj.accountProfile ? obj.accountProfile : undefined,
      createdAt,
      expiresAt,
      ttlMinutes: typeof obj.ttlMinutes === "number" && Number.isFinite(obj.ttlMinutes) ? obj.ttlMinutes : 15,
      nonceHash,
      status,
      completedAt: typeof obj.completedAt === "string" && obj.completedAt ? obj.completedAt : undefined,
      completedBy: typeof obj.completedBy === "string" && obj.completedBy ? obj.completedBy : undefined,
      storageLocation:
        obj.storageLocation === "ram_tmpfs" || obj.storageLocation === "local_vault"
          ? obj.storageLocation
          : undefined,
    });
  }

  return { records, mutated };
}

function writeStoredReauthLinks(db: AgentDatabase, records: ReauthLinkRecord[]): void {
  const bounded = records.slice(0, MAX_STORED_REAUTH_LINKS);
  const scrubbed = scrubJsonValue(bounded);
  const serialized = JSON.stringify(scrubbed);
  const findings = scanForLeakedSecrets(serialized, REAUTH_STATE_KEY);
  if (findings.length > 0) {
    throw new Error(
      `Blocked reauth state persistence due to detected secret pattern (${findings[0]?.kind ?? "secret"}).`,
    );
  }
  db.setState(REAUTH_STATE_KEY, scrubbed);
}

/**
 * Resolves the HMAC signing secret for single-use reauthentication links.
 * Checks LIFTOFF_REAUTH_SECRET, UI_AUTH_TOKEN, and LIFTOFF_MESH_SECRET first, or derives and
 * persists a random 32-byte hex key in .agent-data/.reauth.key with 0600 permissions.
 */
export function resolveReauthSigningSecret(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv =
    env.LIFTOFF_REAUTH_SECRET?.trim() ||
    env.UI_AUTH_TOKEN?.trim() ||
    env.LIFTOFF_MESH_SECRET?.trim();

  if (fromEnv) {
    registerRuntimeSecrets([fromEnv]);
    return fromEnv;
  }

  const baseRepoDir = env.AGENT_REPO_DIR?.trim()
    ? path.resolve(env.AGENT_REPO_DIR.trim())
    : process.cwd();
  const dataDir = env.AGENT_DATA_DIR?.trim()
    ? path.resolve(env.AGENT_DATA_DIR.trim())
    : path.join(baseRepoDir, ".agent-data");
  const keyPath = path.join(dataDir, ".reauth.key");

  try {
    if (fs.existsSync(keyPath)) {
      const existing = fs.readFileSync(keyPath, "utf8").trim();
      if (existing.length >= 32) {
        try {
          fs.chmodSync(keyPath, 0o600);
        } catch {
          // Non-POSIX filesystems ignore chmod
        }
        registerRuntimeSecrets([existing]);
        return existing;
      }
    }

    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const generated = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(keyPath, `${generated}\n`, { encoding: "utf8", mode: 0o600 });
    try {
      fs.chmodSync(keyPath, 0o600);
    } catch {
      // Non-POSIX filesystems ignore chmod
    }
    registerRuntimeSecrets([generated]);
    return generated;
  } catch {
    if (!ephemeralFallbackReauthKey) {
      ephemeralFallbackReauthKey = crypto.randomBytes(32).toString("hex");
      registerRuntimeSecrets([ephemeralFallbackReauthKey]);
    }
    return ephemeralFallbackReauthKey;
  }
}

/**
 * Issues a short-lived, HMAC-signed, single-use reauthentication link and records only the
 * SHA-256 nonceHash in SQLite kv_state alongside a tamper-evident security audit log entry.
 */
export function issueSignedReauthLink(opts: {
  dbPath: string;
  baseUrl?: string;
  provider: string;
  accountProfile?: string;
  envVarName?: string;
  ttlMinutes?: number;
  signingSecret?: string;
  actor?: string;
}): IssuedReauthLink {
  const rawTtl = opts.ttlMinutes ?? 15;
  const ttlMinutes = Number.isFinite(rawTtl)
    ? Math.min(60, Math.max(5, Math.round(rawTtl)))
    : 15;

  const provider = scrubSecrets(opts.provider.trim().toLowerCase() || "claude");
  sanitizeEnvVarName(opts.envVarName, provider);
  const accountProfile = opts.accountProfile?.trim()
    ? scrubSecrets(opts.accountProfile.trim())
    : undefined;
  const actor = scrubSecrets(opts.actor?.trim() || "runtime");

  const sessionId = `reauth-${crypto.randomBytes(6).toString("hex")}`;
  const nonce = crypto.randomBytes(24).toString("hex");
  const nonceHash = sha256Hex(nonce);

  const nowMs = Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + ttlMinutes * 60_000).toISOString();

  const signingSecret = opts.signingSecret?.trim() || resolveReauthSigningSecret();
  registerRuntimeSecrets([signingSecret]);

  const sig = computeReauthSignature({
    signingSecret,
    sessionId,
    provider,
    accountProfile,
    expiresAt,
    nonce,
  });

  const record: ReauthLinkRecord = {
    sessionId,
    provider,
    accountProfile,
    createdAt,
    expiresAt,
    ttlMinutes,
    nonceHash,
    status: "pending",
  };

  const db = new AgentDatabase(opts.dbPath);
  try {
    const { records } = readStoredReauthLinks(db, nowMs);
    const updated = [record, ...records.filter((r) => r.sessionId !== sessionId)];
    writeStoredReauthLinks(db, updated);
    db.appendSecurityAuditEvent({
      eventType: "reauth_link_issued",
      actor,
      summary: `Issued ${ttlMinutes}m single-use reauth link (${sessionId}) for ${provider}${accountProfile ? ` (${accountProfile})` : ""}`,
      metadata: {
        sessionId,
        provider,
        accountProfile: accountProfile ?? "default",
        expiresAt,
        ttlMinutes,
      },
    });
  } finally {
    db.close();
  }

  const rawBaseUrl =
    opts.baseUrl?.trim() ||
    process.env.LIFTOFF_PUBLIC_URL?.trim() ||
    "http://127.0.0.1:8080";
  const cleanBaseUrl = rawBaseUrl.replace(/\/+$/, "");
  const url = `${cleanBaseUrl}/reauth/${encodeURIComponent(sessionId)}?nonce=${encodeURIComponent(nonce)}&sig=${encodeURIComponent(sig)}`;

  const targetLabel = accountProfile ? `${provider} (${accountProfile})` : provider;
  const slackMarkdown =
    `*Session renewal required for ${targetLabel}*\n` +
    `Tap to reauthenticate without SSH (single-use link, valid for ${ttlMinutes} min until ${expiresAt}):\n` +
    `<${url}|Renew ${targetLabel} session>`;
  const plainText =
    `Session renewal required for ${targetLabel}. ` +
    `Open this single-use link within ${ttlMinutes} minutes (expires ${expiresAt}) to renew without SSH: ${url}`;

  return {
    sessionId,
    provider,
    accountProfile,
    url,
    expiresAt,
    ttlMinutes,
    slackMarkdown,
    plainText,
  };
}

function resolveWritableCredentialVault(opts: {
  dbPath: string;
  ramVaultDir?: string;
}): { dirPath: string; storageMode: "ram_tmpfs" | "local_vault" } {
  if (opts.ramVaultDir?.trim()) {
    const customDir = path.resolve(opts.ramVaultDir.trim());
    fs.mkdirSync(customDir, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(customDir, 0o700);
    } catch {
      // Non-POSIX filesystems ignore chmod
    }
    return { dirPath: customDir, storageMode: "ram_tmpfs" };
  }

  if (fs.existsSync("/run")) {
    const runVaultDir = "/run/liftoff-reauth";
    try {
      fs.mkdirSync(runVaultDir, { recursive: true, mode: 0o700 });
      fs.accessSync(runVaultDir, fs.constants.W_OK);
      try {
        fs.chmodSync(runVaultDir, 0o700);
      } catch {
        // Ignore chmod error if already owned appropriately
      }
      return { dirPath: runVaultDir, storageMode: "ram_tmpfs" };
    } catch {
      // Fall back to local reauth-vault directory when /run is root-owned
    }
  }

  const dataDir = path.dirname(path.resolve(opts.dbPath));
  const localVaultDir = path.join(dataDir, "reauth-vault");
  fs.mkdirSync(localVaultDir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(localVaultDir, 0o700);
  } catch {
    // Non-POSIX filesystems ignore chmod
  }
  return { dirPath: localVaultDir, storageMode: "local_vault" };
}

/**
 * Verifies nonce SHA-256 and HMAC-SHA256 signature in constant time, enforces single-use
 * consumption and TTL expiration, optionally writes a refreshed credential to RAM tmpfs or
 * 0600 local vault without logging the secret, and appends a security audit log entry.
 */
export function verifyAndConsumeReauthLink(opts: {
  dbPath: string;
  sessionId: string;
  nonce: string;
  sig: string;
  refreshedCredential?: string;
  envVarName?: string;
  actor?: string;
  signingSecret?: string;
  ramVaultDir?: string;
  nowMs?: number;
}): {
  ok: boolean;
  status: "completed" | "expired" | "invalid" | "replayed";
  provider?: string;
  accountProfile?: string;
  writtenPath?: string;
  storageMode?: "ram_tmpfs" | "local_vault";
  message: string;
} {
  const sessionId = (opts.sessionId ?? "").trim();
  const nonce = (opts.nonce ?? "").trim();
  const sig = (opts.sig ?? "").trim().toLowerCase();
  const actor = scrubSecrets(opts.actor?.trim() || "operator");

  if (opts.refreshedCredential?.trim()) {
    registerRuntimeSecrets([opts.refreshedCredential.trim()]);
  }

  if (opts.envVarName !== undefined && opts.envVarName.trim() !== "") {
    assertSafeReauthEnvVarName(opts.envVarName);
  }

  if (!sessionId || !nonce || !sig || !/^[0-9a-f]+$/.test(sig)) {
    return {
      ok: false,
      status: "invalid",
      message: "Invalid reauthentication link: missing session ID, nonce, or hexadecimal signature.",
    };
  }

  const signingSecret = opts.signingSecret?.trim() || resolveReauthSigningSecret();
  registerRuntimeSecrets([signingSecret]);

  const db = new AgentDatabase(opts.dbPath);
  try {
    const nowMs = opts.nowMs ?? Date.now();
    const raw = db.getState<unknown>(REAUTH_STATE_KEY);
    const rawList: unknown[] = Array.isArray(raw)
      ? raw
      : raw !== null && typeof raw === "object" && Array.isArray((raw as { links?: unknown[] }).links)
        ? ((raw as { links: unknown[] }).links ?? [])
        : [];

    const records: ReauthLinkRecord[] = [];
    for (const entry of rawList) {
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as Record<string, unknown>;
      if (typeof obj.sessionId !== "string" || typeof obj.provider !== "string") continue;
      records.push({
        sessionId: obj.sessionId,
        provider: obj.provider,
        accountProfile:
          typeof obj.accountProfile === "string" && obj.accountProfile ? obj.accountProfile : undefined,
        createdAt: typeof obj.createdAt === "string" ? obj.createdAt : "",
        expiresAt: typeof obj.expiresAt === "string" ? obj.expiresAt : "",
        ttlMinutes: typeof obj.ttlMinutes === "number" ? obj.ttlMinutes : 15,
        nonceHash: typeof obj.nonceHash === "string" ? obj.nonceHash : "",
        status:
          obj.status === "completed" || obj.status === "expired" ? obj.status : "pending",
        completedAt:
          typeof obj.completedAt === "string" && obj.completedAt ? obj.completedAt : undefined,
        completedBy:
          typeof obj.completedBy === "string" && obj.completedBy ? obj.completedBy : undefined,
        storageLocation:
          obj.storageLocation === "ram_tmpfs" || obj.storageLocation === "local_vault"
            ? obj.storageLocation
            : undefined,
      });
    }

    const idx = records.findIndex((r) => r.sessionId === sessionId);
    const target = idx >= 0 ? records[idx] : undefined;
    if (!target) {
      return {
        ok: false,
        status: "invalid",
        message: `Reauthentication session "${scrubSecrets(sessionId)}" was not found.`,
      };
    }

    if (target.status === "completed") {
      return {
        ok: false,
        status: "replayed",
        provider: target.provider,
        accountProfile: target.accountProfile,
        message: `Reauthentication link ${target.sessionId} has already been used and cannot be replayed.`,
      };
    }

    const expiresMs = Date.parse(target.expiresAt);
    if (target.status === "expired" || !Number.isFinite(expiresMs) || nowMs > expiresMs) {
      if (target.status !== "expired") {
        records[idx] = { ...target, status: "expired" };
        writeStoredReauthLinks(db, records);
      }
      return {
        ok: false,
        status: "expired",
        provider: target.provider,
        accountProfile: target.accountProfile,
        message: `Reauthentication link ${target.sessionId} expired at ${target.expiresAt}. Request a fresh link.`,
      };
    }

    const candidateNonceHash = sha256Hex(nonce);
    const expectedSig = computeReauthSignature({
      signingSecret,
      sessionId: target.sessionId,
      provider: target.provider,
      accountProfile: target.accountProfile,
      expiresAt: target.expiresAt,
      nonce,
    });

    const nonceValid = timingSafeHexEqual(candidateNonceHash, target.nonceHash);
    const sigValid = timingSafeHexEqual(sig, expectedSig);
    if (!nonceValid || !sigValid) {
      db.appendSecurityAuditEvent({
        eventType: "reauth_link_invalid",
        actor,
        summary: `Rejected reauth attempt for ${target.sessionId} due to signature or nonce mismatch`,
        metadata: {
          sessionId: target.sessionId,
          provider: target.provider,
        },
      });
      return {
        ok: false,
        status: "invalid",
        provider: target.provider,
        accountProfile: target.accountProfile,
        message: "Invalid reauthentication signature or nonce.",
      };
    }

    let writtenPath: string | undefined;
    let storageMode: "ram_tmpfs" | "local_vault" | undefined;
    const validatedEnvVar = sanitizeEnvVarName(opts.envVarName, target.provider);
    let resolvedEnvVar: string | undefined;

    const cleanCred = opts.refreshedCredential?.replace(/[\r\n]+/g, "").trim() ?? "";
    if (cleanCred) {
      registerRuntimeSecrets([cleanCred]);
      const vault = resolveWritableCredentialVault({
        dbPath: opts.dbPath,
        ramVaultDir: opts.ramVaultDir,
      });
      storageMode = vault.storageMode;
      resolvedEnvVar = validatedEnvVar;

      const safeProvider = sanitizeFilenameToken(target.provider, "provider");
      const safeProfile = sanitizeFilenameToken(target.accountProfile ?? "default", "default");
      writtenPath = path.join(vault.dirPath, `${safeProvider}-${safeProfile}.env`);

      const sanitizedVal = cleanCred.replace(/"/g, '\\"');
      const envLine = `${resolvedEnvVar}="${sanitizedVal}"\n`;
      fs.writeFileSync(writtenPath, envLine, { encoding: "utf8", mode: 0o600 });
      try {
        fs.chmodSync(writtenPath, 0o600);
      } catch {
        // Non-POSIX filesystems ignore chmod
      }
    }

    const completedAt = new Date(nowMs).toISOString();
    const completedRecord: ReauthLinkRecord = {
      ...target,
      status: "completed",
      completedAt,
      completedBy: actor,
      storageLocation: storageMode,
    };
    records[idx] = completedRecord;
    writeStoredReauthLinks(db, records);

    db.appendSecurityAuditEvent({
      eventType: "reauth_link_completed",
      actor,
      summary: `Completed session reauthentication (${target.sessionId}) for ${target.provider}${target.accountProfile ? ` (${target.accountProfile})` : ""}`,
      metadata: {
        sessionId: target.sessionId,
        provider: target.provider,
        accountProfile: target.accountProfile ?? "default",
        credentialStored: Boolean(cleanCred),
        envVarName: resolvedEnvVar ?? "",
        storageMode: storageMode ?? "none",
      },
    });

    const targetLabel = target.accountProfile
      ? `${target.provider} (${target.accountProfile})`
      : target.provider;
    return {
      ok: true,
      status: "completed",
      provider: target.provider,
      accountProfile: target.accountProfile,
      writtenPath,
      storageMode,
      message: storageMode
        ? `Renewed ${targetLabel} credential and stored it in ${storageMode === "ram_tmpfs" ? "RAM tmpfs" : "0600 local vault"}.`
        : `Verified and consumed reauthentication session for ${targetLabel}.`,
    };
  } finally {
    db.close();
  }
}

/**
 * Validates an active `pending` reauthentication link signature & nonce without consuming it yet
 * (used to gate `/oauth/start` before `/oauth/callback` completes and consumes the link).
 */
export function verifyPendingReauthLink(opts: {
  dbPath: string;
  sessionId: string;
  nonce: string;
  sig: string;
  signingSecret?: string;
  nowMs?: number;
}): {
  ok: boolean;
  status: "pending" | "replayed" | "expired" | "invalid";
  provider?: string;
  accountProfile?: string;
  message: string;
} {
  const sessionId = opts.sessionId.trim();
  const nonce = opts.nonce.trim();
  const sig = opts.sig.trim().toLowerCase();
  const nowMs = opts.nowMs ?? Date.now();
  if (!sessionId || !nonce || !sig) {
    return {
      ok: false,
      status: "invalid",
      message: "Missing reauthentication sessionId, nonce, or HMAC signature.",
    };
  }
  const resolvedDbPath = path.resolve(opts.dbPath);
  if (!fs.existsSync(resolvedDbPath)) {
    return {
      ok: false,
      status: "invalid",
      message: "Reauthentication database not initialized.",
    };
  }
  const signingSecret = opts.signingSecret?.trim() || resolveReauthSigningSecret();
  const db = new AgentDatabase(resolvedDbPath);
  try {
    const { records, mutated } = readStoredReauthLinks(db, nowMs);
    if (mutated) {
      writeStoredReauthLinks(db, records);
    }
    const target = records.find((r) => r.sessionId === sessionId);
    if (!target) {
      return {
        ok: false,
        status: "invalid",
        message: `Reauthentication session "${scrubSecrets(sessionId)}" was not found.`,
      };
    }
    if (target.status === "completed") {
      return {
        ok: false,
        status: "replayed",
        provider: target.provider,
        accountProfile: target.accountProfile,
        message: `Reauthentication link ${target.sessionId} has already been used.`,
      };
    }
    const expiresMs = Date.parse(target.expiresAt);
    if (target.status === "expired" || !Number.isFinite(expiresMs) || nowMs > expiresMs) {
      return {
        ok: false,
        status: "expired",
        provider: target.provider,
        accountProfile: target.accountProfile,
        message: `Reauthentication link ${target.sessionId} has expired.`,
      };
    }
    const candidateNonceHash = sha256Hex(nonce);
    const expectedSig = computeReauthSignature({
      signingSecret,
      sessionId: target.sessionId,
      provider: target.provider,
      accountProfile: target.accountProfile,
      expiresAt: target.expiresAt,
      nonce,
    });
    if (
      !timingSafeHexEqual(candidateNonceHash, target.nonceHash) ||
      !timingSafeHexEqual(sig, expectedSig)
    ) {
      return {
        ok: false,
        status: "invalid",
        provider: target.provider,
        accountProfile: target.accountProfile,
        message: "Invalid reauthentication signature or nonce.",
      };
    }
    return {
      ok: true,
      status: "pending",
      provider: target.provider,
      accountProfile: target.accountProfile,
      message: "Valid pending reauthentication session.",
    };
  } finally {
    db.close();
  }
}

/**
 * Lists issued reauthentication link records from SQLite kv_state, automatically marking
 * past-due pending sessions as expired.
 */
export function listReauthLinks(dbPath: string): ReauthLinkRecord[] {
  const resolved = path.resolve(dbPath);
  if (!fs.existsSync(resolved)) {
    return [];
  }
  const db = new AgentDatabase(resolved);
  try {
    const { records, mutated } = readStoredReauthLinks(db);
    if (mutated) {
      writeStoredReauthLinks(db, records);
    }
    return records;
  } finally {
    db.close();
  }
}

/**
 * Renders a self-contained, accessible mobile/desktop HTML portal for 1-tap OAuth renewal
 * or pasting a refreshed CLI session credential without SSH access.
 */
export function renderReauthPortalHtml(opts: {
  sessionId: string;
  provider: string;
  accountProfile?: string;
  expiresAt: string;
  nonce: string;
  sig: string;
}): string {
  const cleanProvider = opts.provider.trim().toLowerCase() || "claude";
  const providerTitle = cleanProvider.charAt(0).toUpperCase() + cleanProvider.slice(1);
  const targetLabel = opts.accountProfile?.trim()
    ? `${providerTitle} (${opts.accountProfile.trim()})`
    : providerTitle;
  const defaultEnvVar = defaultEnvVarForProvider(cleanProvider);
  const supportsBrowserOAuth = OAUTH_CAPABLE_PROVIDERS.has(cleanProvider);

  const safeSessionId = escapeHtml(opts.sessionId);
  const safeProvider = escapeHtml(cleanProvider);
  const safeAccountProfile = escapeHtml(opts.accountProfile?.trim() ?? "");
  const safeTargetLabel = escapeHtml(targetLabel);
  const safeExpiresAt = escapeHtml(opts.expiresAt);
  const safeNonce = escapeHtml(opts.nonce);
  const safeSig = escapeHtml(opts.sig);
  const safeDefaultEnvVar = escapeHtml(defaultEnvVar);

  const oauthHref = `/oauth/start?provider=${encodeURIComponent(cleanProvider)}&reauthSessionId=${encodeURIComponent(opts.sessionId)}&nonce=${encodeURIComponent(opts.nonce)}&sig=${encodeURIComponent(opts.sig)}`;

  const oauthSectionHtml = supportsBrowserOAuth
    ? `<section class="grid-cell" aria-labelledby="oauth-heading">
        <h2 id="oauth-heading">Option 1: Browser OAuth sign-in</h2>
        <p class="supporting-copy">Authorize ${safeTargetLabel} directly in your browser. LiftOff exchanges the authorization code via PKCE and rotates your runtime token automatically.</p>
        <a class="btn btn-secondary" href="${escapeHtml(oauthHref)}">Continue with ${safeTargetLabel} OAuth</a>
      </section>`
    : "";

  const tokenSectionHeading = supportsBrowserOAuth
    ? "Option 2: Paste refreshed session token"
    : `Paste refreshed ${safeTargetLabel} session token`;

  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="referrer" content="no-referrer" />
  <title>Renew ${safeTargetLabel} session | LiftOff</title>
  <script>
    (function () {
      try {
        const saved = sessionStorage.getItem("liftoff-session-theme");
        const theme = saved === "light" || saved === "dark" ? saved : "dark";
        document.documentElement.setAttribute("data-theme", theme);
      } catch (e) {}
    })();
  </script>
  <style>
    :root {
      --bg-canvas: #F8F8F6;
      --bg-surface: #FFFFFF;
      --bg-subtle: #EFEFEC;
      --text-primary: #111110;
      --text-secondary: #444440;
      --accent: #E32A01;
      --accent-hover: #BF2400;
      --accent-text: #C22500;
      --on-accent: #FFFFFF;
      --outline: #E2E1DC;
      --outline-strong: #73726D;
      --ok-bg: #DCFCE7;
      --ok-fg: #14532D;
      --err-bg: #FEE2E2;
      --err-fg: #991B1B;
      --font-sans: "IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      --font-mono: "Commit Mono", ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, monospace;
    }
    [data-theme="dark"] {
      --bg-canvas: #0E0E0E;
      --bg-surface: #161616;
      --bg-subtle: #202020;
      --text-primary: #F5F5F3;
      --text-secondary: #B8B8B2;
      --accent: #E32A01;
      --accent-hover: #FF471A;
      --accent-text: #FF784F;
      --on-accent: #FFFFFF;
      --outline: #282828;
      --outline-strong: #8A8A84;
      --ok-bg: #14261C;
      --ok-fg: #86EFAC;
      --err-bg: #3B1212;
      --err-fg: #FCA5A5;
    }
    *, *::before, *::after { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100dvh;
      font-family: var(--font-sans);
      font-size: 15px;
      line-height: 1.55;
      background: var(--bg-canvas);
      color: var(--text-primary);
      display: flex;
      flex-direction: column;
    }
    a[href], button:not(:disabled), label[for] { cursor: pointer; }
    button:disabled, input:disabled { cursor: not-allowed; opacity: 0.65; }
    :focus-visible { outline: 2px solid var(--accent-text); outline-offset: 2px; }
    code {
      font-family: var(--font-mono);
      font-size: 12px;
      background: var(--bg-subtle);
      padding: 2px 6px;
      border-radius: 2px;
    }
    .topbar {
      border-bottom: 1px solid var(--outline);
      background: var(--bg-surface);
      padding: 12px 24px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
    }
    .brand {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      font-weight: 600;
      color: var(--text-primary);
      text-decoration: none;
    }
    .brand-mark {
      width: 10px;
      height: 10px;
      background: var(--accent);
      flex-shrink: 0;
    }
    .shell {
      width: 100%;
      max-width: 680px;
      margin: 32px auto;
      padding: 0 16px;
      flex: 1;
    }
    .hairline-frame {
      display: grid;
      gap: 1px;
      background: var(--outline);
      border: 1px solid var(--outline);
    }
    .grid-cell {
      background: var(--bg-surface);
      padding: 24px;
    }
    h1 {
      margin: 0 0 8px;
      font-size: 28px;
      font-weight: 300;
      line-height: 1.15;
      letter-spacing: -0.022em;
    }
    h2 {
      margin: 0 0 8px;
      font-size: 18px;
      font-weight: 500;
      line-height: 1.3;
      letter-spacing: -0.01em;
    }
    .supporting-copy {
      margin: 0 0 16px;
      color: var(--text-secondary);
    }
    .meta-table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 16px;
      font-size: 13px;
    }
    .meta-table th, .meta-table td {
      text-align: left;
      padding: 8px 10px;
      border-top: 1px solid var(--outline);
    }
    .meta-table th {
      color: var(--text-secondary);
      font-weight: 500;
      width: 36%;
    }
    .meta-table td {
      font-family: var(--font-mono);
      word-break: break-all;
    }
    .field {
      margin-bottom: 16px;
    }
    .field label {
      display: block;
      font-weight: 500;
      margin-bottom: 6px;
      color: var(--text-primary);
    }
    .input-row {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
    }
    .input-control {
      flex: 1 1 220px;
      width: 100%;
      min-height: 44px;
      padding: 10px 12px;
      font-family: var(--font-mono);
      font-size: 13px;
      color: var(--text-primary);
      background: var(--bg-surface);
      border: 1px solid var(--outline-strong);
      border-radius: 2px;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 44px;
      padding: 10px 16px;
      font-family: var(--font-sans);
      font-size: 15px;
      font-weight: 500;
      text-decoration: none;
      border-radius: 2px;
      transition: transform 160ms cubic-bezier(0.23, 1, 0.32, 1), background-color 160ms cubic-bezier(0.23, 1, 0.32, 1);
    }
    .btn:active:not(:disabled) { transform: scale(0.98); }
    .btn-primary {
      background: var(--accent);
      color: var(--on-accent);
      border: 1px solid var(--accent);
      width: 100%;
    }
    .btn-primary:hover:not(:disabled) {
      background: var(--accent-hover);
      border-color: var(--accent-hover);
    }
    .btn-secondary {
      background: var(--bg-surface);
      color: var(--text-primary);
      border: 1px solid var(--outline-strong);
    }
    .btn-secondary:hover:not(:disabled) {
      background: var(--bg-subtle);
    }
    .status-banner {
      margin-top: 16px;
      padding: 12px;
      border-radius: 2px;
      font-size: 14px;
      border: 1px solid var(--outline);
      background: var(--bg-subtle);
      color: var(--text-secondary);
    }
    .status-banner[data-state="ok"] {
      background: var(--ok-bg);
      color: var(--ok-fg);
      border-color: var(--ok-fg);
    }
    .status-banner[data-state="error"] {
      background: var(--err-bg);
      color: var(--err-fg);
      border-color: var(--err-fg);
    }
    footer {
      border-top: 1px solid var(--outline);
      padding: 16px 24px;
      font-size: 13px;
      color: var(--text-secondary);
      text-align: center;
    }
    @media (prefers-reduced-motion: reduce) {
      .btn { transition: none; }
      .btn:active:not(:disabled) { transform: none; }
    }
  </style>
</head>
<body>
  <header class="topbar">
    <span class="brand"><span class="brand-mark" aria-hidden="true"></span>LiftOff Session Renewal</span>
    <button type="button" id="theme-toggle" class="btn btn-secondary">Switch theme</button>
  </header>

  <main id="main-content" class="shell">
    <div class="hairline-frame">
      <section class="grid-cell">
        <h1>Renew ${safeTargetLabel} session</h1>
        <p class="supporting-copy">Single-use renewal link verified by HMAC-SHA256. Submitted credentials write directly to 0600 RAM tmpfs or vault storage without SSH.</p>
        <table class="meta-table">
          <tbody>
            <tr><th scope="row">Session ID</th><td>${safeSessionId}</td></tr>
            <tr><th scope="row">Target</th><td>${safeTargetLabel}</td></tr>
            <tr><th scope="row">Expires at</th><td>${safeExpiresAt}</td></tr>
          </tbody>
        </table>
      </section>

      ${oauthSectionHtml}

      <section class="grid-cell" aria-labelledby="token-heading">
        <h2 id="token-heading">${tokenSectionHeading}</h2>
        <form id="reauth-form" method="POST" action="/reauth/${safeSessionId}">
          <input type="hidden" name="sessionId" value="${safeSessionId}" />
          <input type="hidden" name="provider" value="${safeProvider}" />
          <input type="hidden" name="accountProfile" value="${safeAccountProfile}" />
          <input type="hidden" name="nonce" value="${safeNonce}" />
          <input type="hidden" name="sig" value="${safeSig}" />

          <div class="field">
            <label for="env-var-name">Runtime variable</label>
            <input
              id="env-var-name"
              name="envVarName"
              type="text"
              class="input-control"
              value="${safeDefaultEnvVar}"
              required
              autocomplete="off"
              spellcheck="false"
            />
          </div>

          <div class="field">
            <label for="refreshed-credential">Refreshed session token or OAuth credential</label>
            <div class="input-row">
              <input
                id="refreshed-credential"
                name="refreshedCredential"
                type="password"
                class="input-control"
                placeholder="Paste renewed token"
                required
                autocomplete="off"
                spellcheck="false"
              />
              <button type="button" id="toggle-visibility" class="btn btn-secondary">Show token</button>
            </div>
          </div>

          <button type="submit" id="submit-btn" class="btn btn-primary">Save renewed credential</button>

          <div id="form-status" class="status-banner" role="status" aria-live="polite">
            Ready to renew ${safeTargetLabel}. This link can only be used once.
          </div>
        </form>
      </section>
    </div>
  </main>

  <footer>
    Credentials are never logged to stdout or SQLite snapshots.
  </footer>

  <script>
    (function () {
      const themeBtn = document.getElementById("theme-toggle");
      if (themeBtn) {
        themeBtn.addEventListener("click", function () {
          const current = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
          const next = current === "dark" ? "light" : "dark";
          document.documentElement.setAttribute("data-theme", next);
          try { localStorage.setItem("liftoff-theme", next); } catch (e) {}
        });
      }

      const toggleVisBtn = document.getElementById("toggle-visibility");
      const credInput = document.getElementById("refreshed-credential");
      if (toggleVisBtn && credInput) {
        toggleVisBtn.addEventListener("click", function () {
          const isHidden = credInput.getAttribute("type") === "password";
          credInput.setAttribute("type", isHidden ? "text" : "password");
          toggleVisBtn.textContent = isHidden ? "Hide token" : "Show token";
        });
      }

      const form = document.getElementById("reauth-form");
      const statusBox = document.getElementById("form-status");
      const submitBtn = document.getElementById("submit-btn");
      if (form && statusBox && submitBtn && window.fetch) {
        form.addEventListener("submit", function (ev) {
          ev.preventDefault();
          const data = new FormData(form);
          const payload = {};
          data.forEach(function (val, key) { payload[key] = String(val); });
          if (!payload.refreshedCredential || !payload.refreshedCredential.trim()) {
            statusBox.setAttribute("data-state", "error");
            statusBox.textContent = "Paste a non-empty credential before saving.";
            return;
          }
          submitBtn.disabled = true;
          statusBox.removeAttribute("data-state");
          statusBox.textContent = "Verifying signature and writing credential to vault...";
          fetch(form.getAttribute("action") || window.location.pathname, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify(payload)
          })
            .then(function (resp) {
              return resp.json().then(function (body) { return { ok: resp.ok, body: body }; });
            })
            .then(function (res) {
              if (res.ok && res.body && res.body.ok) {
                statusBox.setAttribute("data-state", "ok");
                statusBox.textContent = res.body.message || "Session renewed. You can close this tab.";
                if (credInput) { credInput.value = ""; }
              } else {
                submitBtn.disabled = false;
                statusBox.setAttribute("data-state", "error");
                statusBox.textContent = (res.body && res.body.message) || "Renewal failed. Request a fresh link and try again.";
              }
            })
            .catch(function () {
              submitBtn.disabled = false;
              statusBox.setAttribute("data-state", "error");
              statusBox.textContent = "Network error while submitting renewal. Check your connection and retry.";
            });
        });
      }
    })();
  </script>
</body>
</html>`;
}
