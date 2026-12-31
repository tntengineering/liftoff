import fs from "node:fs";
import path from "node:path";
import {
  type AccountCandidateTarget,
  parseAccountCandidateTarget,
} from "./cli-runner/accounts.ts";
import { parseCliAddDirs, parseCliExtraArgs } from "./cli-runner/cli-settings.ts";
import { registerRuntimeSecrets } from "./security/redact.ts";
import { loadUnlockedVaultSecrets } from "./security/vault.ts";
import { type S3AdapterOptions, s3OptionsFromEnv } from "./storage/s3.ts";
import {
  resolveWorkspaceStorageBridgeConfig,
  type WorkspaceStorageAccessMode,
} from "./storage/workspace-bridge.ts";

export type CliProvider =
  | "claude"
  | "codex"
  | "gemini"
  | "grok"
  | "muse"
  | "glm"
  | "kimi"
  | "ergo"
  | "copilot"
  | "kiro"
  | "droid"
  | "hermes"
  | "pi"
  | "prime"
  | "qwen"
  | "ollama"
  | "openai-compat"
  | "opencode"
  | "agy"
  | "mock";
export type AgentExecutionMode = "pipeline" | "workspace" | "hybrid" | "team" | "workflow";
export type SandboxMode = "read-only" | "workspace-write";
export type SandboxDriverSetting = "auto" | "bwrap" | "openshell" | "native";
export type QuotaExhaustionPolicy = "automatic" | "pause";
export type SelfImproveMode = "off" | "propose" | "autonomous";
export type StorageBackend = "local" | "gcs" | "s3" | "none";
export type ExternalDbEngine =
  | "none"
  | "postgres"
  | "turso"
  | "mysql"
  | "cosmosdb"
  | "mongodb"
  | "dynamodb"
  | "redis"
  | "qdrant"
  | "mem0";
export type TokenSaverMode = "off" | "lite" | "caveman" | "ultra";
export type ContextSlimmerMode = "off" | "balanced" | "aggressive";
export type TelemetryProviderSetting =
  | "auto"
  | "off"
  | "otlp"
  | "langfuse"
  | "phoenix"
  | "posthog";
export type ComputerUseVisionEngineSetting =
  | "claude"
  | "gemini"
  | "qwen2.5-vl:3b"
  | `ollama:${string}`;
export type UiAuthMode = "auto" | "iap" | "cloudflare-access" | "token";

export interface AgentConfig {
  trustMode?: "shadow" | "approval" | "autopilot";
  slug: string;
  name: string;
  paused: boolean;
  timezone: string;
  cli: CliProvider;
  accountProfile?: string;
  fallbackClis: CliProvider[];
  fallbackTargets: AccountCandidateTarget[];
  quotaPolicy: QuotaExhaustionPolicy;
  model?: string;
  mode: AgentExecutionMode;
  sandbox: SandboxMode;
  sandboxDriver: SandboxDriverSetting;
  sandboxWriteDirs: string[];
  cliAddDirs: string[];
  workspaceChown: boolean;
  workspaceStorageAccess: WorkspaceStorageAccessMode;
  workspaceStoragePrefixes: string[];
  workspaceTimeoutMs: number;
  workspacePrompt?: string;
  cliKeepEnv: string[];
  cliSettingsFile?: string;
  claudeSettingsFile?: string;
  approvalMode?: string;
  allowedTools: string[];
  cliExtraArgs: string[];
  actionQueue: {
    enabled: boolean;
    maxActionsPerRun: number;
  };
  watchdog: {
    enabled: boolean;
    updateAlerts: boolean;
    maxStaleHours: number;
    alertCooldownMinutes: number;
    alertWebhookUrl?: string;
    heartbeatPingUrl?: string;
  };
  memory: {
    enabled: boolean;
    maxContextChars: number;
    compactThresholdEntries: number;
    selfImproveMode: SelfImproveMode;
    maxActiveLearnedRules: number;
    scopedTopK: number;
    decayHalfLifeDays: number;
  };
  tokenSaver: {
    mode: TokenSaverMode;
    terseAlerts: boolean;
  };
  contextSlimmer: {
    mode: ContextSlimmerMode;
    maxFieldChars: number;
  };
  observability: {
    provider: TelemetryProviderSetting;
    serviceName: string;
    otlpEndpoint?: string;
    otlpHeadersRaw?: string;
    langfuseBaseUrl: string;
    langfusePublicKey?: string;
    langfuseSecretKey?: string;
    phoenixEndpoint?: string;
    phoenixApiKey?: string;
    posthogHost: string;
    posthogApiKey?: string;
    posthogLlmAnalytics: boolean;
    allowLocalCollector: boolean;
  };
  judge: {
    model?: string;
    provider?: string;
    endpoint?: string;
    threshold: number;
  };
  computerUse: {
    enabled: boolean;
    visionEngine: ComputerUseVisionEngineSetting;
    maxSteps: number;
  };
  repoDir: string;
  signalsFile?: string;
  dataDir: string;
  runsDir: string;
  preRunSocket?: string;
  workspaceDir: string;
  rubricPath: string;
  storage: {
    backend: StorageBackend;
    localBucketDir: string;
    gcsBucket?: string;
    hostSocket?: string;
    workspaceProxy?: boolean;
    s3?: S3AdapterOptions;
    backupRetentionDays: number;
  };
  database: {
    externalEngine: ExternalDbEngine;
    externalUrl?: string;
    externalApiKey?: string;
    externalCollection: string;
    awsRegion: string;
    tursoUrl?: string;
    tursoAuthToken?: string;
  };
  ui: {
    enabled: boolean;
    port: number;
    authMode: UiAuthMode;
    adminEmails: Set<string>;
    authToken?: string;
    localDevEmail?: string;
  };
}

/**
 * Parses a standard KEY=VALUE dotenv file without mutating existing environment variables
 * unless `overrideExisting` is true.
 */
export function parseEnvFileContent(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const normalized = line.startsWith("export ") ? line.slice(7).trim() : line;
    const eqIdx = normalized.indexOf("=");
    if (eqIdx <= 0) {
      continue;
    }
    const key = normalized.slice(0, eqIdx).trim();
    let val = normalized.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    result[key] = val;
  }
  return result;
}

const NON_SECRET_ENV_KEYS = new Set([
  "AGENT_SLUG",
  "AGENT_NAME",
  "AGENT_PAUSED",
  "AGENT_TIMEZONE",
  "AGENT_CLI",
  "AGENT_ACCOUNT_PROFILE",
  "AGENT_FALLBACK_CLIS",
  "AGENT_QUOTA_POLICY",
  "AGENT_MODEL",
  "AGENT_MODE",
  "AGENT_SANDBOX",
  "AGENT_SANDBOX_WRITE_DIRS",
  "AGENT_CLI_ADD_DIRS",
  "AGENT_WORKSPACE_CHOWN",
  "AGENT_WORKSPACE_STORAGE_ACCESS",
  "AGENT_WORKSPACE_STORAGE_PREFIXES",
  "AGENT_STORAGE_EXTRA_PREFIXES",
  "LIFTOFF_WORKSPACE_STORAGE_PROXY",
  "AGENT_WORKSPACE_TIMEOUT_MS",
  "AGENT_WORKSPACE_PROMPT",
  "AGENT_WORKSPACE_PROMPT_FILE",
  "AGENT_CLI_KEEP_ENV",
  "AGENT_WORKFLOW_FILE",
  "AGENT_CLI_SETTINGS_FILE",
  "AGENT_APPROVAL_MODE",
  "AGENT_PERMISSION_MODE",
  "AGENT_ALLOWED_TOOLS",
  "AGENT_CLI_EXTRA_ARGS",
  "AGENT_CLAUDE_SETTINGS_FILE",
  "AGENT_CLAUDE_PERMISSION_MODE",
  "AGENT_CLAUDE_ALLOWED_TOOLS",
  "AGENT_BILLING_FAILSAFE",
  "AGENT_LOCKDOWN",
  "AGENT_ALLOWED_EGRESS_HOSTS",
  "ALLOW_PRIVATE_NETWORK_SOURCES",
  "ACTION_QUEUE_ENABLED",
  "ACTION_QUEUE_MAX_PER_RUN",
  "WATCHDOG_ENABLED",
  "AGENT_UPDATE_ALERTS",
  "WATCHDOG_MAX_STALE_HOURS",
  "WATCHDOG_COOLDOWN_MINUTES",
  "AGENT_MEMORY_ENABLED",
  "AGENT_MAX_CONTEXT_CHARS",
  "AGENT_COMPACT_THRESHOLD",
  "AGENT_SELF_IMPROVE_MODE",
  "AGENT_MAX_ACTIVE_LEARNED_RULES",
  "AGENT_MEMORY_SCOPED_TOP_K",
  "AGENT_MEMORY_DECAY_HALF_LIFE_DAYS",
  "AGENT_CONTEXT_SLIMMER",
  "AGENT_CONTEXT_SLIM_MAX_FIELD_CHARS",
  "TELEMETRY_PROVIDER",
  "OTEL_EXPORTER_OTLP_ENDPOINT",
  "OTEL_SERVICE_NAME",
  "LANGFUSE_BASE_URL",
  "LANGFUSE_PUBLIC_KEY",
  "PHOENIX_COLLECTOR_ENDPOINT",
  "POSTHOG_LLM_ANALYTICS",
  "ALLOW_LOCAL_OTEL_COLLECTOR",
  "AGENT_REPO_DIR",
  "AGENT_DATA_DIR",
  "AGENT_ENV_FILE",
  "AGENT_SCHEDULE_ONCALENDAR",
  "AGENT_ENABLE_TRIGGER_WATCHER",
  "AGENT_ENABLE_QUEUE_POLLER",
  "AGENT_POLL_ONCALENDAR",
  "STORAGE_BACKEND",
  "GCS_BUCKET",
  "S3_ENDPOINT",
  "S3_REGION",
  "S3_BUCKET",
  "S3_FORCE_PATH_STYLE",
  "BACKUP_RETENTION_DAYS",
  "EXTERNAL_DB_ENGINE",
  "EXTERNAL_DB_COLLECTION",
  "DYNAMODB_REGION",
  "AGENT_TOKEN_SAVER",
  "AGENT_TERSE_ALERTS",
  "AGENT_JUDGE_MODEL",
  "AGENT_JUDGE_PROVIDER",
  "AGENT_JUDGE_ENDPOINT",
  "AGENT_JUDGE_THRESHOLD",
  "COMPUTER_USE_ENABLED",
  "COMPUTER_USE_VISION",
  "COMPUTER_USE_MAX_STEPS",
  "TURSO_DATABASE_URL",
  "UI_ENABLED",
  "PORT",
  "UI_AUTH_MODE",
  "UI_ADMIN_EMAILS",
  "UI_LOCAL_DEV_EMAIL",
  "GCP_PROJECT_ID",
  "GCP_REGION",
  "GCP_ZONE",
  "GCE_MACHINE_TYPE",
  "GCE_DISK_SIZE_GB",
  "GCE_SWAP_SIZE_GB",
  "GITHUB_REPO",
  "UI_CUSTOM_DOMAIN",
  "GCP_ENABLE_IAP",
  "GCP_RUNTIME_SECRETS",
  "GCP_GITHUB_SSH_SECRET",
  "AZURE_KEYVAULT_NAME",
  "AZURE_RUNTIME_SECRETS",
  "AZURE_RESOURCE_GROUP",
  "AZURE_LOCATION",
  "AZURE_VM_SIZE",
  "DEPLOY_TARGET",
  "DEPLOY_SSH_HOST",
  "HOST_PROVIDER",
  "VPS_PROVIDER",
  "FLY_APP",
  "DO_APP_ID",
  "RENDER_SERVICE_ID",
  "RAILWAY_PROJECT_ID",
  "RAILWAY_ENVIRONMENT_ID",
  "RAILWAY_SERVICE_ID",
  "VPS_RAM_MB",
  "INFRA_MONTHLY_COST_USD",
  "OLLAMA_HOST",
  "OPENAI_COMPAT_BASE_URL",
  "JIRA_BASE_URL",
  "JIRA_EMAIL",
  "DATABRICKS_HOST",
  "DATABRICKS_WAREHOUSE_ID",
  "DATABRICKS_CATALOG",
  "DATABRICKS_SCHEMA",
  "CLICKHOUSE_URL",
  "CLICKHOUSE_USER",
  "CLICKHOUSE_DATABASE",
  "DBT_CLOUD_ACCOUNT_ID",
  "DBT_ENVIRONMENT_ID",
  "DBT_JOB_ID",
  "DBT_CLOUD_HOST",
  "DBT_SEMANTIC_LAYER_URL",
  "POSTHOG_PROJECT_ID",
  "POSTHOG_HOST",
  "AGENT_SANDBOX_DRIVER",
  "OPENSHELL_GATEWAY_URL",
  "OPENSHELL_POLICY_PATH",
  "LIFTOFF_UNLINK_ENV_FILE_ON_LOAD",
  "LIFTOFF_DISABLE_BWRAP",
  "LIFTOFF_STORAGE_SOCKET",
  "LIFTOFF_PRE_RUN_SOCKET",
]);

function loadEnvFileIfPresent(
  filePath: string,
  env: NodeJS.ProcessEnv,
  trackAsSecrets: boolean,
  scoped?: NodeJS.ProcessEnv,
): void {
  if (!fs.existsSync(filePath)) {
    return;
  }
  const parsed = parseEnvFileContent(fs.readFileSync(filePath, "utf8"));
  const candidateSecrets: string[] = [];
  for (const [key, val] of Object.entries(parsed)) {
    // One wizard process can manage several agents with different inputs and permissions.
    if (scoped && (key === "AGENT_SIGNALS_FILE" || key === "AGENT_TRUST_MODE")) {
      scoped[key] ??= val;
      continue;
    }
    if (env[key] === undefined) {
      env[key] = val;
    }
    const effective = env[key] ?? val;
    const isNonSecretCliOverride =
      /^AGENT_[A-Z0-9_]+_(?:SETTINGS_FILE|APPROVAL_MODE|PERMISSION_MODE|ALLOWED_TOOLS|EXTRA_ARGS)$/i.test(
        key,
      );
    if (
      effective &&
      effective.length >= 8 &&
      (trackAsSecrets ||
        (!NON_SECRET_ENV_KEYS.has(key) &&
          !isNonSecretCliOverride &&
          /(TOKEN|SECRET|KEY|PASSWORD|WEBHOOK)/i.test(key)))
    ) {
      candidateSecrets.push(effective);
    }
  }
  if (candidateSecrets.length > 0) {
    registerRuntimeSecrets(candidateSecrets);
  }
}

function nonEmpty(val: string | undefined): string | undefined {
  const trimmed = val?.trim();
  return trimmed ? trimmed : undefined;
}

const MAX_NODE_TIMEOUT_MS = 2_147_483_647;

export function parseWorkspaceTimeoutMs(raw: string | undefined, fallback = 600_000): number {
  const v = nonEmpty(raw)?.toLowerCase();
  if (!v) return fallback;
  if (["0", "none", "off", "unlimited", "infinite", "infinity"].includes(v)) {
    return MAX_NODE_TIMEOUT_MS;
  }
  const unitMatch = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h)$/.exec(v);
  if (unitMatch) {
    const amount = Number.parseFloat(unitMatch[1] ?? "0");
    const unit = unitMatch[2];
    const mult =
      unit === "h" ? 3_600_000 : unit === "m" ? 60_000 : unit === "s" ? 1_000 : 1;
    const ms = Math.round(amount * mult);
    if (Number.isFinite(ms) && ms > 0) {
      return Math.min(MAX_NODE_TIMEOUT_MS, Math.max(1_000, ms));
    }
  }
  if (/^\d+$/.test(v)) {
    const ms = Number.parseInt(v, 10);
    if (Number.isFinite(ms) && ms > 0) {
      return Math.min(MAX_NODE_TIMEOUT_MS, Math.max(1_000, ms));
    }
  }
  throw new Error(
    `Invalid AGENT_WORKSPACE_TIMEOUT_MS "${raw}". Expected milliseconds (e.g. 14400000), a duration (e.g. 4h, 90m), or 0 for unlimited.`,
  );
}

const FORBIDDEN_SANDBOX_WRITE_EXACT = new Set([
  "/",
  "/bin",
  "/sbin",
  "/usr",
  "/usr/bin",
  "/usr/sbin",
  "/usr/local",
  "/usr/local/bin",
  "/usr/local/sbin",
  "/lib",
  "/lib64",
  "/etc",
  "/boot",
  "/proc",
  "/sys",
  "/dev",
  "/root",
  "/run",
]);

const FORBIDDEN_SANDBOX_WRITE_PREFIXES = [
  "/etc/",
  "/boot/",
  "/proc/",
  "/sys/",
  "/dev/",
  "/usr/",
  "/bin/",
  "/sbin/",
  "/lib/",
  "/lib64/",
  "/root/",
  "/run/systemd",
  "/run/lock",
  "/run/liftoff",
  "/run/secrets",
  "/run/credentials",
];

export function assertSafeSandboxWriteDir(resolvedDir: string): string {
  const normalized = path.resolve(resolvedDir);
  const posixForm = normalized.replace(/\\/g, "/");
  if (
    FORBIDDEN_SANDBOX_WRITE_EXACT.has(posixForm) ||
    FORBIDDEN_SANDBOX_WRITE_PREFIXES.some(
      (prefix) => posixForm === prefix.slice(0, -1) || posixForm.startsWith(prefix),
    ) ||
    /(?:^|\/)\.(?:ssh|aws|gnupg)(?:\/|$)/i.test(posixForm)
  ) {
    throw new Error(
      `Refusing unsafe AGENT_SANDBOX_WRITE_DIRS path "${resolvedDir}". Specify a dedicated data directory such as /var/lib/<app>.`,
    );
  }
  return normalized;
}

export function parseSandboxWriteDirs(
  raw: string | undefined,
  baseDir = process.cwd(),
): string[] {
  const trimmed = nonEmpty(raw);
  if (!trimmed) return [];
  const parts = trimmed.split(process.platform === "win32" ? /[,;]/ : /[,:]/);
  const seen = new Set<string>();
  const dirs: string[] = [];
  for (const part of parts) {
    const entry = part.trim();
    if (!entry) continue;
    const candidate = assertSafeSandboxWriteDir(path.resolve(baseDir, entry));
    if (!seen.has(candidate)) {
      seen.add(candidate);
      dirs.push(candidate);
    }
  }
  return dirs;
}

function parseBool(val: string | undefined, fallback: boolean): boolean {
  const v = nonEmpty(val)?.toLowerCase();
  if (!v) return fallback;
  if (["1", "true", "yes", "on"].includes(v)) return true;
  if (["0", "false", "no", "off"].includes(v)) return false;
  return fallback;
}

function parseEnum<T extends string>(
  raw: string | undefined,
  allowed: readonly T[],
  fallback: T,
  label: string,
): T {
  const v = nonEmpty(raw)?.toLowerCase();
  if (!v) return fallback;
  if ((allowed as readonly string[]).includes(v)) {
    return v as T;
  }
  throw new Error(`Invalid ${label} "${raw}". Expected one of: ${allowed.join(", ")}`);
}

export function normalizeEmail(raw: string): string | undefined {
  let trimmed = raw.trim();
  const angleMatch = /<([^<>]+)>/.exec(trimmed);
  if (angleMatch?.[1]) {
    trimmed = angleMatch[1].trim();
  }
  const iapPrefix = "accounts.google.com:";
  if (trimmed.toLowerCase().startsWith(iapPrefix)) {
    trimmed = trimmed.slice(iapPrefix.length).trim();
  }
  const lower = trimmed.toLowerCase();
  const parts = lower.split("@");
  if (parts.length !== 2) return undefined;
  const [local, domain] = parts;
  if (!local || !domain || (!domain.includes(".") && domain !== "localhost")) return undefined;
  if (/[\s,:;<>"\\]/.test(lower)) return undefined;
  return lower;
}

export function loadConfig(overrides: Partial<NodeJS.ProcessEnv> = {}): AgentConfig {
  const baseRepoDir = path.resolve(
    nonEmpty(overrides.AGENT_REPO_DIR ?? process.env.AGENT_REPO_DIR) ?? process.cwd(),
  );

  // Load file-based defaults into process.env without overriding existing process.env keys.
  // Keep .secrets.env and reauth-vault/*.env scoped to localVaultEnv rather than mutating global process.env.
  const runtimeSecretEnvFile = nonEmpty(overrides.AGENT_ENV_FILE ?? process.env.AGENT_ENV_FILE);
  if (runtimeSecretEnvFile) {
    loadEnvFileIfPresent(runtimeSecretEnvFile, process.env, true);
    if (
      parseBool(
        overrides.LIFTOFF_UNLINK_ENV_FILE_ON_LOAD ?? process.env.LIFTOFF_UNLINK_ENV_FILE_ON_LOAD,
        false,
      ) &&
      fs.existsSync(runtimeSecretEnvFile)
    ) {
      try {
        fs.unlinkSync(runtimeSecretEnvFile);
      } catch {
        // Non-fatal if mounted read-only
      }
    }
  }
  const scoped: NodeJS.ProcessEnv = {};
  loadEnvFileIfPresent(path.join(baseRepoDir, ".env"), process.env, false, scoped);
  loadEnvFileIfPresent(path.join(baseRepoDir, "agent.config.env"), process.env, false, scoped);

  const localVaultEnv: NodeJS.ProcessEnv = {
    ...loadUnlockedVaultSecrets(baseRepoDir),
  };
  loadEnvFileIfPresent(path.join(baseRepoDir, ".secrets.env"), localVaultEnv, true);

  const prelimDataDir = path.resolve(
    nonEmpty(overrides.AGENT_DATA_DIR ?? process.env.AGENT_DATA_DIR) ??
      path.join(baseRepoDir, ".agent-data"),
  );
  const reauthVaultDir = path.join(prelimDataDir, "reauth-vault");
  if (fs.existsSync(reauthVaultDir)) {
    try {
      for (const entry of fs.readdirSync(reauthVaultDir).sort()) {
        if (entry.endsWith(".env")) {
          loadEnvFileIfPresent(path.join(reauthVaultDir, entry), localVaultEnv, true);
        }
      }
    } catch {
      // Non-fatal if reauth-vault directory is unreadable
    }
  }

  // Precedence: explicit `overrides` > `process.env` > `.secrets.env`/`reauth-vault` (never leak `overrides` or `.secrets.env` into `process.env`)
  const env: NodeJS.ProcessEnv = { ...localVaultEnv, ...process.env, ...overrides };
  const repoDir = path.resolve(nonEmpty(env.AGENT_REPO_DIR) ?? baseRepoDir);

  // Also register any secret-shaped environment variables present in effective env
  const envSecrets: string[] = [];
  for (const [k, v] of Object.entries(env)) {
    if (v && v.length >= 8 && !NON_SECRET_ENV_KEYS.has(k) && /(TOKEN|SECRET|KEY|PASSWORD)/i.test(k)) {
      envSecrets.push(v);
    }
  }
  registerRuntimeSecrets(envSecrets);

  const slug = nonEmpty(env.AGENT_SLUG) ?? "my-agent";
  const name = nonEmpty(env.AGENT_NAME) ?? "Autonomous Agent";
  const timezone = nonEmpty(env.AGENT_TIMEZONE) ?? "America/New_York";
  const allowedClis: readonly CliProvider[] = [
    "claude",
    "codex",
    "gemini",
    "grok",
    "muse",
    "glm",
    "kimi",
    "ergo",
    "copilot",
    "kiro",
    "droid",
    "hermes",
    "pi",
    "prime",
    "qwen",
    "ollama",
    "openai-compat",
    "opencode",
    "agy",
    "mock",
  ];
  const rawPrimarySpec = nonEmpty(env.AGENT_CLI) ?? "claude";
  const parsedPrimary = parseAccountCandidateTarget(rawPrimarySpec);
  const cli = parseEnum<CliProvider>(parsedPrimary.cli, allowedClis, "claude", "AGENT_CLI");
  const accountProfile =
    nonEmpty(env.AGENT_ACCOUNT_PROFILE)?.toLowerCase().replace(/[^a-z0-9_-]/g, "") ||
    parsedPrimary.accountProfile;

  const fallbackClis: CliProvider[] = [];
  const fallbackTargets: AccountCandidateTarget[] = [];
  const primaryKey = `${cli}:${accountProfile ?? ""}`;
  const seenKeys = new Set<string>([primaryKey]);

  for (const part of (env.AGENT_FALLBACK_CLIS ?? "").split(",")) {
    const clean = part.trim().toLowerCase();
    if (!clean) continue;
    const target = parseAccountCandidateTarget(clean);
    const key = `${target.cli}:${target.accountProfile ?? ""}`;
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      fallbackTargets.push(target);
      if (target.cli !== cli && !fallbackClis.includes(target.cli)) {
        fallbackClis.push(target.cli);
      }
    }
  }
  const rawQuotaPolicy = nonEmpty(env.AGENT_QUOTA_POLICY)?.toLowerCase();
  const quotaPolicy: QuotaExhaustionPolicy =
    rawQuotaPolicy === "pause" || rawQuotaPolicy === "pause-and-advise"
      ? "pause"
      : "automatic";
  const model = nonEmpty(env.AGENT_MODEL);

  const actionMaxRaw = Number.parseInt(nonEmpty(env.ACTION_QUEUE_MAX_PER_RUN) ?? "5", 10);
  const maxActionsPerRun =
    Number.isFinite(actionMaxRaw) && actionMaxRaw >= 1 ? Math.min(25, actionMaxRaw) : 5;

  const staleHoursRaw = Number.parseFloat(nonEmpty(env.WATCHDOG_MAX_STALE_HOURS) ?? "26");
  const maxStaleHours =
    Number.isFinite(staleHoursRaw) && staleHoursRaw > 0 ? staleHoursRaw : 26;
  const cooldownRaw = Number.parseInt(nonEmpty(env.WATCHDOG_COOLDOWN_MINUTES) ?? "120", 10);
  const alertCooldownMinutes =
    Number.isFinite(cooldownRaw) && cooldownRaw >= 0 ? cooldownRaw : 120;
  const mode = parseEnum<AgentExecutionMode>(
    env.AGENT_MODE,
    ["pipeline", "workspace", "hybrid", "team", "workflow"],
    "hybrid",
    "AGENT_MODE",
  );
  const sandbox = parseEnum<SandboxMode>(
    env.AGENT_SANDBOX,
    ["read-only", "workspace-write"],
    "read-only",
    "AGENT_SANDBOX",
  );
  const rawDriver = nonEmpty(env.AGENT_SANDBOX_DRIVER)?.toLowerCase();
  const sandboxDriver: SandboxDriverSetting =
    rawDriver === "bwrap" || rawDriver === "bubblewrap"
      ? "bwrap"
      : rawDriver === "openshell" || rawDriver === "nemoclaw"
        ? "openshell"
        : rawDriver === "native" || rawDriver === "off" || rawDriver === "none"
          ? "native"
          : "auto";
  const selfImproveMode = parseEnum<SelfImproveMode>(
    env.AGENT_SELF_IMPROVE_MODE,
    ["off", "propose", "autonomous"],
    "propose",
    "AGENT_SELF_IMPROVE_MODE",
  );
  const maxContextCharsRaw = Number.parseInt(nonEmpty(env.AGENT_MAX_CONTEXT_CHARS) ?? "4000", 10);
  const maxContextChars =
    Number.isFinite(maxContextCharsRaw) && maxContextCharsRaw >= 500 ? maxContextCharsRaw : 4000;
  const compactThresholdRaw = Number.parseInt(nonEmpty(env.AGENT_COMPACT_THRESHOLD) ?? "6", 10);
  const compactThresholdEntries =
    Number.isFinite(compactThresholdRaw) && compactThresholdRaw >= 2 ? compactThresholdRaw : 6;
  const maxRulesRaw = Number.parseInt(nonEmpty(env.AGENT_MAX_ACTIVE_LEARNED_RULES) ?? "20", 10);
  const maxActiveLearnedRules =
    Number.isFinite(maxRulesRaw) && maxRulesRaw >= 1 ? maxRulesRaw : 20;
  const scopedTopKRaw = Number.parseInt(nonEmpty(env.AGENT_MEMORY_SCOPED_TOP_K) ?? "12", 10);
  const scopedTopK =
    Number.isFinite(scopedTopKRaw) && scopedTopKRaw >= 1 ? scopedTopKRaw : 12;
  const decayHalfLifeRaw = Number.parseFloat(
    nonEmpty(env.AGENT_MEMORY_DECAY_HALF_LIFE_DAYS) ?? "45",
  );
  const decayHalfLifeDays =
    Number.isFinite(decayHalfLifeRaw) && decayHalfLifeRaw >= 1 ? decayHalfLifeRaw : 45;

  const dataDir = path.resolve(nonEmpty(env.AGENT_DATA_DIR) ?? path.join(repoDir, ".agent-data"));
  const runsDir = path.join(dataDir, "runs");
  const workspaceDir = path.resolve(
    nonEmpty(env.AGENT_WORKSPACE_DIR) ?? path.join(repoDir, "agent", "workspace"),
  );
  const rubricPath = path.resolve(
    nonEmpty(env.AGENT_RUBRIC_PATH) ?? path.join(repoDir, "agent", "RUBRIC.md"),
  );
  const workspaceTimeoutMs = parseWorkspaceTimeoutMs(env.AGENT_WORKSPACE_TIMEOUT_MS, 600_000);
  const sandboxWriteDirs = parseSandboxWriteDirs(env.AGENT_SANDBOX_WRITE_DIRS, repoDir);
  const cliAddDirs = parseCliAddDirs(env.AGENT_CLI_ADD_DIRS, repoDir);
  const workspaceChown = parseBool(env.AGENT_WORKSPACE_CHOWN, false);
  const wsStorageCfg = resolveWorkspaceStorageBridgeConfig(env);
  let workspacePrompt: string | undefined;
  const rawPromptFile = nonEmpty(env.AGENT_WORKSPACE_PROMPT_FILE);
  if (rawPromptFile) {
    const absPromptPath = path.isAbsolute(rawPromptFile)
      ? path.resolve(rawPromptFile)
      : fs.existsSync(path.resolve(repoDir, rawPromptFile))
        ? path.resolve(repoDir, rawPromptFile)
        : path.resolve(workspaceDir, rawPromptFile);
    if (!fs.existsSync(absPromptPath)) {
      throw new Error(`AGENT_WORKSPACE_PROMPT_FILE not found: ${absPromptPath}`);
    }
    workspacePrompt = fs.readFileSync(absPromptPath, "utf8").trim() || undefined;
  } else {
    workspacePrompt = nonEmpty(env.AGENT_WORKSPACE_PROMPT);
  }
  const cliKeepEnv = (nonEmpty(env.AGENT_CLI_KEEP_ENV) ?? "")
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const resolveSettingsPathOrInline = (rawVal: string | undefined): string | undefined => {
    const cleaned = nonEmpty(rawVal);
    if (!cleaned) return undefined;
    if (cleaned.startsWith("{")) return cleaned;
    if (path.isAbsolute(cleaned)) return path.resolve(cleaned);
    const repoCandidate = path.resolve(repoDir, cleaned);
    const wsCandidate = path.resolve(workspaceDir, cleaned);
    return !fs.existsSync(repoCandidate) && fs.existsSync(wsCandidate)
      ? wsCandidate
      : repoCandidate;
  };
  const cliSettingsFile = resolveSettingsPathOrInline(env.AGENT_CLI_SETTINGS_FILE);
  const claudeSettingsFile = resolveSettingsPathOrInline(env.AGENT_CLAUDE_SETTINGS_FILE);
  const approvalMode = nonEmpty(env.AGENT_APPROVAL_MODE ?? env.AGENT_PERMISSION_MODE);
  const allowedTools = (nonEmpty(env.AGENT_ALLOWED_TOOLS) ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const cliExtraArgs = parseCliExtraArgs(env.AGENT_CLI_EXTRA_ARGS);

  const backend = parseEnum<StorageBackend>(
    env.STORAGE_BACKEND,
    ["local", "gcs", "s3", "none"],
    "local",
    "STORAGE_BACKEND",
  );
  const localBucketDir = path.join(dataDir, "bucket");
  const gcsBucket = nonEmpty(env.GCS_BUCKET);

  let s3Config: AgentConfig["storage"]["s3"];
  const hostSocket = nonEmpty(env.LIFTOFF_STORAGE_SOCKET);
  if (backend === "s3" && !hostSocket) {
    s3Config = s3OptionsFromEnv(env);
  }

  if (backend === "gcs" && !gcsBucket && !hostSocket) {
    throw new Error("STORAGE_BACKEND=gcs requires GCS_BUCKET to be set");
  }

  const rawRetention = nonEmpty(env.BACKUP_RETENTION_DAYS)?.toLowerCase();
  let backupRetentionDays = 365;
  if (rawRetention) {
    if (["0", "unlimited", "forever", "infinite", "none"].includes(rawRetention)) {
      backupRetentionDays = 0;
    } else {
      const parsedDays = Number.parseInt(rawRetention, 10);
      if (Number.isFinite(parsedDays) && parsedDays >= 0) {
        backupRetentionDays = parsedDays;
      }
    }
  }

  const externalUrl = nonEmpty(env.EXTERNAL_DB_URL);
  const tursoUrl = nonEmpty(env.TURSO_DATABASE_URL);
  const tursoAuthToken = nonEmpty(env.TURSO_AUTH_TOKEN);
  const externalApiKey =
    nonEmpty(env.EXTERNAL_DB_API_KEY) ??
    nonEmpty(env.QDRANT_API_KEY) ??
    nonEmpty(env.MEM0_API_KEY) ??
    nonEmpty(env.COSMOS_KEY) ??
    nonEmpty(env.UPSTASH_REDIS_REST_TOKEN) ??
    nonEmpty(env.MONGODB_DATA_API_KEY);
  const externalCollection = nonEmpty(env.EXTERNAL_DB_COLLECTION) ?? "liftoff_memory";
  const awsRegion = nonEmpty(env.DYNAMODB_REGION) ?? nonEmpty(env.AWS_REGION) ?? "us-east-1";
  if (externalUrl && externalUrl.length >= 12) {
    registerRuntimeSecrets([externalUrl]);
  }
  if (externalApiKey && externalApiKey.length >= 8) {
    registerRuntimeSecrets([externalApiKey]);
  }
  const rawExternalEngine = nonEmpty(env.EXTERNAL_DB_ENGINE)?.toLowerCase();
  let inferredExternalEngine: ExternalDbEngine = "none";
  if (!rawExternalEngine) {
    if (tursoUrl) {
      inferredExternalEngine = "turso";
    } else if (externalUrl?.startsWith("postgres://") || externalUrl?.startsWith("postgresql://")) {
      inferredExternalEngine = "postgres";
    } else if (externalUrl?.startsWith("mysql://") || externalUrl?.startsWith("mariadb://")) {
      inferredExternalEngine = "mysql";
    } else if (externalUrl?.startsWith("libsql://")) {
      inferredExternalEngine = "turso";
    } else if (externalUrl?.startsWith("mongodb://") || externalUrl?.startsWith("mongodb+srv://")) {
      inferredExternalEngine = "mongodb";
    } else if (externalUrl?.startsWith("redis://") || externalUrl?.startsWith("rediss://")) {
      inferredExternalEngine = "redis";
    } else if (externalUrl?.includes(".documents.azure.com")) {
      inferredExternalEngine = "cosmosdb";
    } else if (externalUrl?.includes("qdrant")) {
      inferredExternalEngine = "qdrant";
    } else if (externalUrl?.includes("mem0.ai")) {
      inferredExternalEngine = "mem0";
    }
  }
  const externalEngine = rawExternalEngine
    ? parseEnum<ExternalDbEngine>(
        rawExternalEngine,
        [
          "none",
          "postgres",
          "turso",
          "mysql",
          "cosmosdb",
          "mongodb",
          "dynamodb",
          "redis",
          "qdrant",
          "mem0",
        ],
        "none",
        "EXTERNAL_DB_ENGINE",
      )
    : inferredExternalEngine;

  const tokenSaverMode = parseEnum<TokenSaverMode>(
    env.AGENT_TOKEN_SAVER,
    ["off", "lite", "caveman", "ultra"],
    "off",
    "AGENT_TOKEN_SAVER",
  );
  const terseAlerts = parseBool(env.AGENT_TERSE_ALERTS, false);

  const contextSlimmerMode = parseEnum<ContextSlimmerMode>(
    env.AGENT_CONTEXT_SLIMMER,
    ["off", "balanced", "aggressive"],
    "balanced",
    "AGENT_CONTEXT_SLIMMER",
  );
  const maxFieldCharsRaw = Number.parseInt(
    nonEmpty(env.AGENT_CONTEXT_SLIM_MAX_FIELD_CHARS) ??
      (contextSlimmerMode === "aggressive" ? "500" : "1200"),
    10,
  );
  const contextSlimMaxFieldChars =
    Number.isFinite(maxFieldCharsRaw) && maxFieldCharsRaw >= 120 ? maxFieldCharsRaw : 1200;

  const telemetryProvider = parseEnum<TelemetryProviderSetting>(
    env.TELEMETRY_PROVIDER,
    ["auto", "off", "otlp", "langfuse", "phoenix", "posthog"],
    "auto",
    "TELEMETRY_PROVIDER",
  );
  const otlpEndpoint = nonEmpty(env.OTEL_EXPORTER_OTLP_ENDPOINT);
  const otlpHeadersRaw = nonEmpty(env.OTEL_EXPORTER_OTLP_HEADERS);
  const langfuseBaseUrl = (nonEmpty(env.LANGFUSE_BASE_URL) ?? "https://cloud.langfuse.com").replace(
    /\/+$/,
    "",
  );
  const langfusePublicKey = nonEmpty(env.LANGFUSE_PUBLIC_KEY);
  const langfuseSecretKey = nonEmpty(env.LANGFUSE_SECRET_KEY);
  const phoenixEndpoint = nonEmpty(env.PHOENIX_COLLECTOR_ENDPOINT);
  const phoenixApiKey = nonEmpty(env.PHOENIX_API_KEY);
  const posthogHost = (nonEmpty(env.POSTHOG_HOST) ?? "https://us.i.posthog.com").replace(/\/+$/, "");
  const posthogApiKey =
    nonEmpty(env.POSTHOG_PROJECT_API_KEY) ?? nonEmpty(env.POSTHOG_PERSONAL_API_KEY);
  const posthogLlmAnalytics = parseBool(env.POSTHOG_LLM_ANALYTICS, false);
  const allowLocalCollector = parseBool(env.ALLOW_LOCAL_OTEL_COLLECTOR, false);
  for (const maybeSecret of [
    otlpHeadersRaw,
    langfuseSecretKey,
    phoenixApiKey,
    posthogApiKey,
  ]) {
    if (maybeSecret && maybeSecret.length >= 8) {
      registerRuntimeSecrets([maybeSecret]);
    }
  }

  const judgeThresholdRaw = Number.parseFloat(nonEmpty(env.AGENT_JUDGE_THRESHOLD) ?? "0.75");
  const judgeThreshold = Number.isFinite(judgeThresholdRaw)
    ? Math.min(0.99, Math.max(0.05, Math.round(judgeThresholdRaw * 1000) / 1000))
    : 0.75;

  const computerUseEnabled = parseBool(env.COMPUTER_USE_ENABLED, false);
  const rawVision = nonEmpty(env.COMPUTER_USE_VISION)?.toLowerCase();
  let computerUseVision: ComputerUseVisionEngineSetting = "qwen2.5-vl:3b";
  if (rawVision === "claude") {
    computerUseVision = "claude";
  } else if (rawVision === "gemini") {
    computerUseVision = "gemini";
  } else if (rawVision === "qwen2.5-vl:3b" || rawVision === "qwen2.5vl:3b") {
    computerUseVision = "qwen2.5-vl:3b";
  } else if (rawVision?.startsWith("ollama:")) {
    computerUseVision = rawVision as `ollama:${string}`;
  } else if (rawVision) {
    computerUseVision = `ollama:${rawVision}`;
  }
  const maxStepsRaw = Number.parseInt(nonEmpty(env.COMPUTER_USE_MAX_STEPS) ?? "8", 10);
  const computerUseMaxSteps = Number.isFinite(maxStepsRaw)
    ? Math.min(30, Math.max(1, maxStepsRaw))
    : 8;

  const adminEmails = new Set<string>();
  for (const entry of (env.UI_ADMIN_EMAILS ?? "").split(",")) {
    const norm = normalizeEmail(entry);
    if (norm) adminEmails.add(norm);
  }

  const portRaw = Number.parseInt(nonEmpty(env.PORT) ?? "8080", 10);
  const port = Number.isFinite(portRaw) && portRaw > 0 ? portRaw : 8080;
  const authMode = parseEnum<UiAuthMode>(
    env.UI_AUTH_MODE,
    ["auto", "iap", "cloudflare-access", "token"],
    "auto",
    "UI_AUTH_MODE",
  );

  return {
    slug,
    name,
    paused: parseBool(env.AGENT_PAUSED, false),
    trustMode: nonEmpty(env.AGENT_TRUST_MODE ?? scoped.AGENT_TRUST_MODE)
      ? parseEnum(env.AGENT_TRUST_MODE ?? scoped.AGENT_TRUST_MODE,
        ["shadow", "approval", "autopilot"] as const, "approval", "AGENT_TRUST_MODE")
      : undefined,
    timezone,
    cli,
    accountProfile,
    fallbackClis,
    fallbackTargets,
    quotaPolicy,
    model,
    mode,
    sandbox,
    sandboxDriver,
    sandboxWriteDirs,
    cliAddDirs,
    workspaceChown,
    workspaceStorageAccess: wsStorageCfg.mode,
    workspaceStoragePrefixes: wsStorageCfg.allowedPrefixes,
    workspaceTimeoutMs,
    workspacePrompt,
    cliKeepEnv,
    cliSettingsFile,
    claudeSettingsFile,
    approvalMode,
    allowedTools,
    cliExtraArgs,
    actionQueue: {
      enabled: parseBool(env.ACTION_QUEUE_ENABLED, false),
      maxActionsPerRun,
    },
    watchdog: {
      enabled: parseBool(env.WATCHDOG_ENABLED, true),
      updateAlerts: parseBool(env.AGENT_UPDATE_ALERTS, true),
      maxStaleHours,
      alertCooldownMinutes,
      alertWebhookUrl: nonEmpty(env.WATCHDOG_ALERT_WEBHOOK_URL),
      heartbeatPingUrl: nonEmpty(env.HEARTBEAT_PING_URL),
    },
    memory: {
      enabled: parseBool(env.AGENT_MEMORY_ENABLED, true),
      maxContextChars,
      compactThresholdEntries,
      selfImproveMode,
      maxActiveLearnedRules,
      scopedTopK,
      decayHalfLifeDays,
    },
    tokenSaver: {
      mode: tokenSaverMode,
      terseAlerts,
    },
    contextSlimmer: {
      mode: contextSlimmerMode,
      maxFieldChars: contextSlimMaxFieldChars,
    },
    observability: {
      provider: telemetryProvider,
      serviceName: nonEmpty(env.OTEL_SERVICE_NAME) ?? `liftoff-${slug}`,
      otlpEndpoint,
      otlpHeadersRaw,
      langfuseBaseUrl,
      langfusePublicKey,
      langfuseSecretKey,
      phoenixEndpoint,
      phoenixApiKey,
      posthogHost,
      posthogApiKey,
      posthogLlmAnalytics,
      allowLocalCollector,
    },
    judge: {
      model: nonEmpty(env.AGENT_JUDGE_MODEL),
      provider: nonEmpty(env.AGENT_JUDGE_PROVIDER),
      endpoint: nonEmpty(env.AGENT_JUDGE_ENDPOINT),
      threshold: judgeThreshold,
    },
    computerUse: {
      enabled: computerUseEnabled,
      visionEngine: computerUseVision,
      maxSteps: computerUseMaxSteps,
    },
    repoDir,
    signalsFile: nonEmpty(env.AGENT_SIGNALS_FILE ?? scoped.AGENT_SIGNALS_FILE),
    dataDir,
    runsDir,
    preRunSocket: nonEmpty(env.LIFTOFF_PRE_RUN_SOCKET),
    workspaceDir,
    rubricPath,
    storage: {
      backend,
      localBucketDir,
      gcsBucket,
      hostSocket,
      workspaceProxy: parseBool(env.LIFTOFF_WORKSPACE_STORAGE_PROXY, false),
      s3: s3Config,
      backupRetentionDays,
    },
    database: {
      externalEngine,
      externalUrl,
      externalApiKey,
      externalCollection,
      awsRegion,
      tursoUrl,
      tursoAuthToken,
    },
    ui: {
      enabled: parseBool(env.UI_ENABLED, true),
      port,
      authMode,
      adminEmails,
      authToken: nonEmpty(env.UI_AUTH_TOKEN),
      localDevEmail: nonEmpty(env.UI_LOCAL_DEV_EMAIL)
        ? normalizeEmail(env.UI_LOCAL_DEV_EMAIL!)
        : undefined,
    },
  };
}
