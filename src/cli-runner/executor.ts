import { AsyncLocalStorage } from "node:async_hooks";
import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type CliProvider,
  loadConfig,
  parseWorkspaceTimeoutMs,
  type SandboxMode,
} from "../config.ts";
import { observeSandboxLaunch } from "../security/control-evidence.ts";
import { type ResolvedOsSandboxDriver, wrapSpawnWithOsSandbox } from "../security/os-sandbox.ts";
import { normalizeOpenModelPullInput } from "../onboarding/vm-capabilities.ts";
import { resolveCrossPlatformSpawnSpec } from "../onboarding/windows-compat.ts";
import {
  type ActiveWorkspaceStorageBridge,
  createStorageAdapter,
  resolveWorkspaceStorageBridgeConfig,
  type StorageAdapter,
  startScopedWorkspaceStorageBridge,
  type WorkspaceStorageAccessMode,
} from "../storage/index.ts";
import { resolveAccountProfileDir } from "./accounts.ts";
import {
  type ProviderCliSettingsInput,
  prepareProviderCliConfig,
  resolveEffectiveAllowedTools,
  resolveEffectiveApprovalMode,
  resolveEffectiveCliAddDirs,
  resolveEffectiveCliExtraArgs,
  resolveRawSettingsForCli,
} from "./cli-settings.ts";
import type { JsonSchema } from "./schema-validator.ts";

const sandboxExecutionStore = new AsyncLocalStorage<{
  cli: CliProvider;
  sandboxMode: SandboxMode;
  scratchDir?: string;
  extraReadOnlyBinds?: string[];
  extraWriteDirs?: string[];
}>();

export class CliExecutionError extends Error {
  public readonly cli: CliProvider;
  public readonly accountProfile?: string;
  public readonly exitCode: number;
  public readonly partialStdout: string;
  public readonly stderr: string;

  constructor(opts: {
    message: string;
    cli: CliProvider;
    accountProfile?: string;
    exitCode: number;
    partialStdout?: string;
    stderr?: string;
  }) {
    super(opts.message);
    this.name = "CliExecutionError";
    this.cli = opts.cli;
    this.accountProfile = opts.accountProfile;
    this.exitCode = opts.exitCode;
    this.partialStdout = opts.partialStdout ?? "";
    this.stderr = opts.stderr ?? "";
  }
}

export interface AuthCheckResult {
  cli: CliProvider;
  accountProfile?: string;
  authenticated: boolean;
  detail: string;
  loginHint: string;
}

export interface StructuredExecutionRequest {
  cli: CliProvider;
  accountProfile?: string;
  model?: string;
  prompt: string;
  schema: JsonSchema;
  workDir: string;
  timeoutMs?: number;
  reasoningEffort?: "low" | "medium" | "high";
}

export interface WorkspaceExecutionRequest {
  cli: CliProvider;
  accountProfile?: string;
  model?: string;
  prompt: string;
  workspaceDir: string;
  sandbox: SandboxMode;
  outputSchema?: JsonSchema;
  allowedTools?: string[];
  approvalMode?: string;
  maxTurns?: number;
  timeoutMs?: number;
  cliSettingsFile?: string;
  claudeSettingsFile?: string;
  cliExtraArgs?: string[];
  cliAddDirs?: string[];
  sandboxWriteDirs?: string[];
  workspaceStorageAccess?: WorkspaceStorageAccessMode;
  workspaceStoragePrefixes?: string[];
  storageAdapter?: StorageAdapter;
}

export interface WorkspaceExecutionResult {
  summaryText: string;
  structuredOutput?: unknown;
  durationMs: number;
}

export interface SubscriptionCliExecutor {
  checkAuthStatus(cli: CliProvider, accountProfile?: string): Promise<AuthCheckResult>;
  executeStructured(req: StructuredExecutionRequest): Promise<unknown>;
  executeWorkspaceAgent(req: WorkspaceExecutionRequest): Promise<WorkspaceExecutionResult>;
}

interface SpawnResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export function allowsApiKeyBilling(env: NodeJS.ProcessEnv = process.env): boolean {
  return ["1", "true", "yes"].includes((env.ALLOW_API_KEY_BILLING ?? "").trim().toLowerCase());
}

/**
 * Strips per-token API & Vertex billing environment variables by default so `claude`, `codex`,
 * and `gemini` strictly run against the user's flat-rate subscription rather than incurring
 * surprise pay-per-token API or GCP Vertex AI usage.
 *
 * Set `ALLOW_API_KEY_BILLING=true` only if you intentionally want pay-per-token API fallback.
 */
const NEVER_KEEP_CONTROL_PLANE_KEYS = new Set([
  "UI_AUTH_TOKEN",
  "UI_PROXY_JWT_PUBLIC_KEY",
  "S3_SECRET_ACCESS_KEY",
  "S3_SESSION_TOKEN",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "REPLY_WEBHOOK_SECRET",
  "INBOUND_WEBHOOK_SECRET",
  "INBOUND_WEBHOOK_SECRET_REPLY",
  "AGENT_MESH_SECRET",
  "LIFTOFF_MESH_SECRET",
  "LIFTOFF_REAUTH_SECRET",
  "CLAUDE_DUET_WEBHOOK_SECRET",
  "OPENAI_DOTS_WEBHOOK_SECRET",
  "OPENBOT_WEBHOOK_SECRET",
  "EXTERNAL_DB_URL",
  "EXTERNAL_DB_API_KEY",
  "TURSO_AUTH_TOKEN",
  "LIFTOFF_STORAGE_SOCKET",
  "LIFTOFF_WORKSPACE_STORAGE_PROXY",
  "LIFTOFF_HOST_GROUP",
  "LIFTOFF_PRE_RUN_SOCKET",
  "LIFTOFF_PRE_RUN_PROGRAM",
  "LIFTOFF_LISTEN_SOCKET",
  "GOOGLE_OAUTH_ACCESS_TOKEN",
  "GOOGLE_OAUTH_ACCESS_TOKEN_FILE",
  "LIFTOFF_VAULT_KEY",
  "LIFTOFF_VAULT_PASSPHRASE",
  "LIFTOFF_KEY_DIR",
  "LIFTOFF_DOCKER_SECRETS_DIR",
  "LIFTOFF_META_READ_TOKEN",
  "LIFTOFF_HUBSPOT_READ_TOKEN",
  "LIFTOFF_FEED_TOKEN",
  "AGENT_ENV_FILE",
  "CREDENTIALS_DIRECTORY",
]);

export function parseCliKeepEnvKeys(raw: string | undefined): Set<string> {
  const out = new Set<string>();
  if (!raw?.trim()) return out;
  for (const token of raw.split(/[\s,;]+/)) {
    const clean = token.trim();
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(clean) && !NEVER_KEEP_CONTROL_PLANE_KEYS.has(clean)) {
      out.add(clean);
    }
  }
  return out;
}

export function summarizeCliFailureDetail(stderr: string, stdout: string, maxLen = 400): string {
  const cleanStderr = stderr.trim();
  const cleanStdout = stdout.trim();

  let extractedFromStdout = "";
  if (cleanStdout) {
    try {
      const parsed = extractJsonFromCliOutput(cleanStdout);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>;
        if (typeof rec.result === "string" && rec.result.trim()) {
          extractedFromStdout = rec.result.trim();
        } else if (typeof rec.error === "string" && rec.error.trim()) {
          extractedFromStdout = rec.error.trim();
        } else if (rec.error && typeof rec.error === "object") {
          const errRec = rec.error as Record<string, unknown>;
          if (typeof errRec.message === "string" && errRec.message.trim()) {
            extractedFromStdout = errRec.message.trim();
          }
        } else if (typeof rec.message === "string" && rec.message.trim()) {
          extractedFromStdout = rec.message.trim();
        } else if (typeof rec.response === "string" && rec.response.trim()) {
          extractedFromStdout = rec.response.trim();
        }
      }
    } catch {
      // Plain text stdout; fall back to tail of stdout when stderr is empty
    }
    if (!extractedFromStdout && !cleanStderr) {
      extractedFromStdout = cleanStdout.slice(-maxLen).trim();
    }
  }

  if (cleanStderr && extractedFromStdout && !cleanStderr.includes(extractedFromStdout)) {
    return `${cleanStderr.slice(0, maxLen)} | ${extractedFromStdout.slice(0, maxLen)}`.slice(
      0,
      maxLen,
    );
  }
  return (cleanStderr || extractedFromStdout || cleanStdout.slice(-maxLen)).slice(0, maxLen);
}

export function buildSubscriptionSafeEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  if (!allowsApiKeyBilling(env)) {
    delete env.ANTHROPIC_API_KEY;
    delete env.OPENAI_API_KEY;
    delete env.GEMINI_API_KEY;
    delete env.GOOGLE_API_KEY;
    delete env.GOOGLE_GENAI_USE_VERTEXAI;
    delete env.XAI_API_KEY;
    delete env.META_API_KEY;
  }

  // Strip LiftOff control-plane, storage, webhook, and mesh secrets from LLM subprocesses
  // so prompt-injected tools cannot exfiltrate server credentials.
  const allowControlPlaneEnv = ["1", "true", "yes"].includes(
    (env.ALLOW_CONTROL_PLANE_ENV_IN_CLI ?? "").trim().toLowerCase(),
  );
  if (!allowControlPlaneEnv) {
    const keepKeys = parseCliKeepEnvKeys(env.AGENT_CLI_KEEP_ENV);
    const strippedControlPlaneKeys = [
      ...NEVER_KEEP_CONTROL_PLANE_KEYS,
      "SLACK_SIGNING_SECRET",
      "SLACK_BOT_TOKEN",
      "SLACK_READ_TOKEN",
      "SLACK_REFRESH_TOKEN",
      "SLACK_CLIENT_SECRET",
      "SLACK_WEBHOOK_URL",
      "TEAMS_WEBHOOK_URL",
      "OUTBOUND_WEBHOOK_URL",
      "HUBSPOT_ACCESS_TOKEN",
      "HUBSPOT_REFRESH_TOKEN",
      "HUBSPOT_CLIENT_SECRET",
      "LINEAR_API_KEY",
      "LINEAR_REFRESH_TOKEN",
      "LINEAR_CLIENT_SECRET",
      "GMAIL_ACCESS_TOKEN",
      "GMAIL_REFRESH_TOKEN",
      "GMAIL_CLIENT_SECRET",
      "GOOGLE_SHEETS_CLIENT_SECRET",
      "GOOGLE_SHEETS_ACCESS_TOKEN",
      "GOOGLE_SHEETS_REFRESH_TOKEN",
      "LIFTOFF_META_READ_TOKEN",
      "LIFTOFF_HUBSPOT_READ_TOKEN",
      "LIFTOFF_FEED_TOKEN",
      "MS_GRAPH_ACCESS_TOKEN",
      "MS_GRAPH_REFRESH_TOKEN",
      "MS_CLIENT_SECRET",
      "ZENDESK_API_TOKEN",
      "SERVICENOW_PASSWORD",
      "CLICKUP_API_TOKEN",
      "JIRA_API_TOKEN",
      "SALESFORCE_ACCESS_TOKEN",
      "SNOWFLAKE_TOKEN",
      "SNOWFLAKE_ACCESS_TOKEN",
      "DATABRICKS_TOKEN",
      "CLICKHOUSE_PASSWORD",
      "DBT_SERVICE_TOKEN",
      "POSTHOG_PERSONAL_API_KEY",
      "POSTHOG_PROJECT_API_KEY",
      "LANGFUSE_SECRET_KEY",
      "PHOENIX_API_KEY",
      "OTEL_EXPORTER_OTLP_HEADERS",
      "HELICONE_API_KEY",
      "BIGQUERY_SERVICE_ACCOUNT_JSON",
      "BIGQUERY_REFRESH_TOKEN",
      "BIGQUERY_CLIENT_SECRET",
      "QDRANT_API_KEY",
      "MEM0_API_KEY",
      "COSMOS_KEY",
      "UPSTASH_REDIS_REST_TOKEN",
      "MONGODB_DATA_API_KEY",
      "CLOUDFLARE_API_TOKEN",
      "DIGITALOCEAN_ACCESS_TOKEN",
      "HCLOUD_TOKEN",
      "LINODE_CLI_TOKEN",
      "FLY_API_TOKEN",
      "RENDER_API_KEY",
      "RAILWAY_TOKEN",
      "RAILWAY_API_TOKEN",
      "AZURE_CLIENT_SECRET",
    ];
    for (const k of strippedControlPlaneKeys) {
      if (NEVER_KEEP_CONTROL_PLANE_KEYS.has(k) || !keepKeys.has(k)) {
        delete env[k];
      }
    }
    for (const key of Object.keys(env)) {
      if (key.startsWith("INBOUND_WEBHOOK_SECRET_")) {
        delete env[key];
      }
    }
  }
  return env;
}

/**
 * Applies isolated credential profile directories (`CODEX_HOME`, `CLAUDE_CONFIG_DIR` /
 * `CLAUDE_CODE_OAUTH_TOKEN_<PROFILE>`, `GEMINI_CLI_HOME`) when `accountProfile` is specified,
 * enabling seamless multi-account pools on the SAME model (e.g. `codex:work` -> `codex:personal`).
 */
export function buildProfileAwareEnv(
  cli: CliProvider,
  accountProfile?: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env = buildSubscriptionSafeEnv(baseEnv);
  const prof = accountProfile?.trim();
  if (!prof || prof === "default") {
    return env;
  }
  const profUpper = prof.toUpperCase().replace(/[^A-Z0-9_]/g, "_");
  const profDir = resolveAccountProfileDir(cli, prof);
  fs.mkdirSync(profDir, { recursive: true });

  if (cli === "codex") {
    env.CODEX_HOME = profDir;
  } else if (cli === "claude") {
    const profileToken = baseEnv[`CLAUDE_CODE_OAUTH_TOKEN_${profUpper}`]?.trim();
    if (profileToken) {
      env.CLAUDE_CODE_OAUTH_TOKEN = profileToken;
    } else {
      env.CLAUDE_CONFIG_DIR = profDir;
    }
  } else if (cli === "gemini") {
    env.GEMINI_CLI_HOME = profDir;
  } else if (cli === "grok") {
    env.GROK_HOME = profDir;
  } else if (cli === "muse") {
    env.MUSE_HOME = profDir;
  } else if (cli === "glm") {
    const profileKey = baseEnv[`GLM_CODING_PLAN_KEY_${profUpper}`]?.trim() || baseEnv[`ZAI_CODING_PLAN_KEY_${profUpper}`]?.trim();
    if (profileKey) {
      env.GLM_CODING_PLAN_KEY = profileKey;
    } else {
      env.GLM_HOME = profDir;
    }
  } else if (cli === "kimi") {
    const profileKey = baseEnv[`KIMI_CODING_PLAN_KEY_${profUpper}`]?.trim();
    if (profileKey) {
      env.KIMI_CODING_PLAN_KEY = profileKey;
    } else {
      env.KIMI_HOME = profDir;
    }
  } else if (cli === "ergo" || cli === "kiro") {
    env.ERGO_HOME = profDir;
    env.KIRO_HOME = profDir;
  } else if (cli === "copilot") {
    env.COPILOT_HOME = profDir;
  } else if (cli === "droid") {
    env.FACTORY_HOME = profDir;
  } else if (cli === "hermes") {
    env.HERMES_HOME = profDir;
  } else if (cli === "pi") {
    env.PI_CODING_AGENT_DIR = profDir;
  } else if (cli === "prime") {
    env.PRIME_HOME = profDir;
  } else if (cli === "qwen") {
    env.QWEN_HOME = profDir;
  }
  return env;
}

export const DEFAULT_MAX_STDOUT_BYTES = 8 * 1024 * 1024;
export const DEFAULT_MAX_STDERR_BYTES = 1 * 1024 * 1024;

const activeChildProcesses = new Set<ChildProcess>();

export function registerActiveChildProcess(child: ChildProcess): () => void {
  activeChildProcesses.add(child);
  return () => {
    activeChildProcesses.delete(child);
  };
}

/**
 * Terminates a spawned child process and its entire process group on POSIX (`-pid`)
 * and Windows (`taskkill /T /F /PID`) so grandchildren cannot linger or hold pipes open.
 */
export function terminateChildProcessTree(
  child: ChildProcess,
  signal: NodeJS.Signals = "SIGTERM",
): void {
  if (process.platform === "win32") {
    if (signal === "SIGKILL" && child.pid) {
      try {
        const killer = spawn("taskkill", ["/T", "/F", "/PID", String(child.pid)], {
          stdio: "ignore",
          windowsHide: true,
        });
        killer.on("error", () => {});
        killer.unref();
        return;
      } catch {
        // Fall back to direct child.kill below
      }
    }
    try {
      child.kill(signal);
    } catch {
      // Child already exited
    }
    return;
  }

  if (child.pid) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Fall back to direct child.kill if not process-group leader or already exited
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Child already exited
  }
}

/**
 * Terminates all active child process trees tracked by the executor.
 */
export function killAllActiveChildProcesses(signal: NodeJS.Signals = "SIGTERM"): void {
  for (const child of [...activeChildProcesses]) {
    terminateChildProcessTree(child, signal);
  }
}

export function runCommandWithStdin(
  command: string,
  args: string[],
  options: {
    cwd: string;
    stdinText?: string;
    timeoutMs: number;
    env?: NodeJS.ProcessEnv;
    cli?: CliProvider;
    accountProfile?: string;
    maxStdoutBytes?: number;
    maxStderrBytes?: number;
  },
): Promise<SpawnResult> {
  const effectiveEnv = options.env ?? buildSubscriptionSafeEnv();
  const sandboxCtx = sandboxExecutionStore.getStore();
  const resolvedCli: CliProvider = options.cli ?? sandboxCtx?.cli ?? (command as CliProvider);
  const maxStdoutBytes = options.maxStdoutBytes ?? DEFAULT_MAX_STDOUT_BYTES;
  const maxStderrBytes = options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES;
  let spawnCmd = command;
  let spawnArgs = args;
  let spawnEnv = effectiveEnv;
  let driver: ResolvedOsSandboxDriver | undefined;
  if (sandboxCtx) {
    const repoDir = effectiveEnv.AGENT_REPO_DIR?.trim() || process.cwd();
    const sandboxEnv: NodeJS.ProcessEnv = sandboxCtx.scratchDir
      ? { ...effectiveEnv, LIFTOFF_INTERNAL_SCRATCH_DIR: sandboxCtx.scratchDir }
      : effectiveEnv;
    const wrapped = wrapSpawnWithOsSandbox({
      repoDir,
      command,
      args,
      cwd: options.cwd,
      sandboxMode: sandboxCtx.sandboxMode,
      cli: sandboxCtx.cli,
      env: sandboxEnv,
      extraReadOnlyBinds: sandboxCtx.extraReadOnlyBinds,
      extraWriteDirs: sandboxCtx.extraWriteDirs,
    });
    spawnCmd = wrapped.command;
    driver = wrapped.driverUsed;
    spawnArgs = wrapped.args;
    spawnEnv = { ...wrapped.env };
    delete spawnEnv.LIFTOFF_INTERNAL_SCRATCH_DIR;
  }

  const winSpec = resolveCrossPlatformSpawnSpec(spawnCmd, spawnArgs, {
    env: spawnEnv,
  });

  return new Promise((resolve, reject) => {
    const child = spawn(winSpec.command, winSpec.args, {
      cwd: options.cwd,
      env: spawnEnv,
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
      windowsVerbatimArguments: winSpec.windowsVerbatimArguments,
    });
    const unregisterChild = registerActiveChildProcess(child);
    if (driver && sandboxCtx) {
      observeSandboxLaunch(child, driver, sandboxCtx.sandboxMode);
    }

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let outputLimitExceeded = false;
    let settled = false;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    let forceSettleTimer: ReturnType<typeof setTimeout> | undefined;

    const clearTimers = (): void => {
      clearTimeout(timer);
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = undefined;
      }
      if (forceSettleTimer) {
        clearTimeout(forceSettleTimer);
        forceSettleTimer = undefined;
      }
    };

    const destroyStreams = (): void => {
      try {
        child.stdout?.destroy();
      } catch {
        // ignore stream teardown race
      }
      try {
        child.stderr?.destroy();
      } catch {
        // ignore stream teardown race
      }
      try {
        child.stdin?.destroy();
      } catch {
        // ignore stream teardown race
      }
    };

    const settleResolve = (res: SpawnResult): void => {
      if (settled) return;
      settled = true;
      unregisterChild();
      clearTimers();
      resolve(res);
    };

    const settleReject = (err: Error): void => {
      if (settled) return;
      settled = true;
      unregisterChild();
      clearTimers();
      reject(err);
    };

    child.stdout.on("error", () => {});
    child.stderr.on("error", () => {});
    child.stdin.on("error", () => {});

    const safeTimeoutMs = Math.min(2_147_483_647, Math.max(100, options.timeoutMs));
    const timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      terminateChildProcessTree(child, "SIGTERM");
      graceTimer = setTimeout(() => {
        if (settled) return;
        terminateChildProcessTree(child, "SIGKILL");
        destroyStreams();
        forceSettleTimer = setTimeout(() => {
          settleReject(new Error(`"${command}" timed out after ${options.timeoutMs}ms`));
        }, 500);
      }, 3_000);
    }, safeTimeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      if (settled || outputLimitExceeded) return;
      stdoutBytes += chunk.byteLength;
      if (stdoutBytes > maxStdoutBytes) {
        outputLimitExceeded = true;
        const partialTail = Buffer.concat(stdoutChunks).toString("utf8").slice(-32_768);
        const stderrTail = Buffer.concat(stderrChunks).toString("utf8");
        const limitLabel =
          maxStdoutBytes === DEFAULT_MAX_STDOUT_BYTES
            ? "8 MB"
            : `${Math.round((maxStdoutBytes / (1024 * 1024)) * 100) / 100} MB`;
        terminateChildProcessTree(child, "SIGKILL");
        settleReject(
          new CliExecutionError({
            message: `CLI output exceeded ${limitLabel} safety limit`,
            cli: resolvedCli,
            accountProfile: options.accountProfile,
            exitCode: 137,
            partialStdout: partialTail,
            stderr: stderrTail,
          }),
        );
        destroyStreams();
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr.on("data", (chunk: Buffer) => {
      if (settled) return;
      if (chunk.byteLength >= maxStderrBytes) {
        stderrChunks.length = 0;
        const tail = chunk.subarray(chunk.byteLength - maxStderrBytes);
        stderrChunks.push(tail);
        stderrBytes = tail.byteLength;
        return;
      }
      stderrChunks.push(chunk);
      stderrBytes += chunk.byteLength;
      while (stderrBytes > maxStderrBytes && stderrChunks.length > 0) {
        const head = stderrChunks[0]!;
        const overflow = stderrBytes - maxStderrBytes;
        if (head.byteLength <= overflow) {
          stderrChunks.shift();
          stderrBytes -= head.byteLength;
        } else {
          stderrChunks[0] = head.subarray(overflow);
          stderrBytes -= overflow;
        }
      }
    });

    child.on("error", (err) => {
      settleReject(new Error(`Failed spawning "${command}": ${err.message}`));
    });

    child.on("close", (code) => {
      if (settled) return;
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      if (timedOut) {
        settleReject(new Error(`"${command}" timed out after ${options.timeoutMs}ms`));
        return;
      }
      settleResolve({
        exitCode: code ?? 1,
        stdout,
        stderr,
      });
    });

    try {
      if (options.stdinText !== undefined) {
        child.stdin.write(options.stdinText, "utf8");
      }
      child.stdin.end();
    } catch {
      // Early child exit before stdin flush is handled by stdin error listener and close event
    }
  });
}

export function extractJsonFromCliOutput(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("CLI returned empty output");
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    // Strip markdown ```json ... ``` fences if present
    const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
    if (fenceMatch?.[1]) {
      try {
        return JSON.parse(fenceMatch[1].trim());
      } catch {
        // continue to brace extraction below
      }
    }
    // Attempt extracting outermost JSON object if CLI printed banner lines around it
    const firstBrace = trimmed.indexOf("{");
    const lastBrace = trimmed.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
    }
    throw new Error(`Could not locate valid JSON object in CLI output: ${trimmed.slice(0, 240)}`);
  }
}

function resolveOllamaBaseUrl(baseEnv: NodeJS.ProcessEnv = process.env): string {
  return (baseEnv.OLLAMA_HOST?.trim() || "http://127.0.0.1:11434").replace(/\/+$/, "");
}

function isStrictLoopbackHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const h = parsed.hostname.toLowerCase();
    return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
  } catch {
    return false;
  }
}

export function resolveHarnessOpenModelEnv(
  cli: CliProvider,
  accountProfile?: string,
  requestedModel?: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
): { env: NodeJS.ProcessEnv; effectiveModel?: string; isLocalOpenBrain: boolean } {
  const env = buildProfileAwareEnv(cli, accountProfile, baseEnv);
  if (env.GITHUB_TOKEN?.trim() && !env.GH_TOKEN?.trim()) {
    env.GH_TOKEN = env.GITHUB_TOKEN.trim();
  }
  const reqTrim = (requestedModel ?? "").trim();
  const explicitPrefix =
    reqTrim.toLowerCase().startsWith("ollama:") || reqTrim.toLowerCase().startsWith("ollama/");
  const configuredOpen = (baseEnv.AGENT_OPEN_MODEL ?? "").trim();
  const rawOpenTag = explicitPrefix
    ? normalizeOpenModelPullInput(reqTrim)
    : configuredOpen
      ? normalizeOpenModelPullInput(configuredOpen)
      : "";

  const ollamaBase = resolveOllamaBaseUrl(baseEnv);
  if (!rawOpenTag || !isStrictLoopbackHttpUrl(ollamaBase)) {
    return {
      env,
      effectiveModel: reqTrim || undefined,
      isLocalOpenBrain: false,
    };
  }

  env.OLLAMA_HOST = ollamaBase;
  const cleanTag = normalizeOpenModelPullInput(reqTrim || rawOpenTag);

  if (cli === "opencode") {
    return {
      env,
      effectiveModel: cleanTag.startsWith("ollama/") ? cleanTag : `ollama/${cleanTag}`,
      isLocalOpenBrain: true,
    };
  }
  if (cli === "claude") {
    env.ANTHROPIC_BASE_URL = ollamaBase;
    env.ANTHROPIC_AUTH_TOKEN = "ollama";
    return {
      env,
      effectiveModel: cleanTag,
      isLocalOpenBrain: true,
    };
  }
  if (
    cli === "codex" ||
    cli === "hermes" ||
    cli === "qwen" ||
    cli === "pi" ||
    cli === "droid"
  ) {
    env.OPENAI_BASE_URL = `${ollamaBase}/v1`;
    env.OPENAI_API_KEY = "ollama";
    return {
      env,
      effectiveModel: cleanTag,
      isLocalOpenBrain: true,
    };
  }
  return {
    env,
    effectiveModel: reqTrim || cleanTag,
    isLocalOpenBrain: true,
  };
}

function resolveOpenAiCompatBaseUrl(): string {
  return (process.env.OPENAI_COMPAT_BASE_URL?.trim() || "http://127.0.0.1:1234/v1").replace(
    /\/+$/,
    "",
  );
}

async function fetchFirstOllamaModel(baseUrl: string): Promise<string[]> {
  const resp = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(5_000) });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} from ${baseUrl}/api/tags`);
  }
  const body = (await resp.json()) as { models?: Array<{ name?: string }> };
  return (body.models ?? []).map((m) => m.name ?? "").filter(Boolean);
}

export function resolveWritableCliScratchDir(
  preferredParentDir: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const candidates: string[] = [path.join(preferredParentDir, ".cli-scratch")];
  const dataDir = env.AGENT_DATA_DIR?.trim();
  if (dataDir) {
    candidates.push(path.join(path.resolve(dataDir), ".cli-scratch"));
  }
  const uidSuffix = typeof process.getuid === "function" ? String(process.getuid()) : String(process.pid);
  candidates.push(path.join(os.tmpdir(), `liftoff-cli-scratch-${uidSuffix}`));

  let lastErr: unknown;
  for (const candidate of candidates) {
    try {
      fs.mkdirSync(candidate, { recursive: true });
      fs.accessSync(candidate, fs.constants.W_OK);
      return candidate;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error
    ? lastErr
    : new Error(`Unable to create a writable .cli-scratch directory for ${preferredParentDir}`);
}

function claudeSettingsHasDefaultMode(settingsArg: string): boolean {
  try {
    const rawJson = settingsArg.startsWith("{")
      ? settingsArg
      : fs.existsSync(settingsArg)
        ? fs.readFileSync(settingsArg, "utf8")
        : "";
    if (!rawJson.trim()) return false;
    const parsed: unknown = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== "object") return false;
    const perms = (parsed as { permissions?: unknown }).permissions;
    if (!perms || typeof perms !== "object") return false;
    const mode = (perms as { defaultMode?: unknown }).defaultMode;
    return typeof mode === "string" && mode.trim().length > 0;
  } catch {
    return false;
  }
}

export function resolveClaudeSettingsArgument(
  explicitSettings: string | undefined,
  env: NodeJS.ProcessEnv,
  workspaceDir: string,
  cli: CliProvider = "claude",
  universalSettingsFile?: string,
): string | undefined {
  const prepared = prepareProviderCliConfig({
    cli,
    sandbox: "read-only",
    workspaceDir,
    baseEnv: env,
    input: {
      cliSettingsFile: universalSettingsFile,
      claudeSettingsFile: explicitSettings,
    },
    getScratchDir: () => resolveWritableCliScratchDir(workspaceDir, env),
  });
  return (
    prepared.resolvedSettingsFileOrJson ??
    resolveRawSettingsForCli(
      cli,
      { cliSettingsFile: universalSettingsFile, claudeSettingsFile: explicitSettings },
      env,
      workspaceDir,
    )
  );
}

export function resolveClaudeWorkspaceArgs(
  req: WorkspaceExecutionRequest,
  env: NodeJS.ProcessEnv = process.env,
  effectiveModel?: string,
  includeJsonOutputFormat = true,
): string[] {
  const args: string[] = ["-p"];
  if (includeJsonOutputFormat) {
    args.push("--output-format", "json");
  }
  if (effectiveModel) {
    args.push("--model", effectiveModel);
  }
  const settingsArg = resolveClaudeSettingsArgument(
    req.claudeSettingsFile,
    env,
    req.workspaceDir,
    req.cli,
    req.cliSettingsFile,
  );
  if (settingsArg) {
    args.push("--settings", settingsArg);
  }
  if (req.maxTurns) {
    args.push("--max-turns", String(req.maxTurns));
  }
  if (req.outputSchema) {
    if (!includeJsonOutputFormat) {
      args.push("--output-format", "json");
    }
    args.push("--json-schema", JSON.stringify(req.outputSchema));
  }
  const effectiveAddDirs = resolveEffectiveCliAddDirs(
    req.cli,
    req.cliAddDirs,
    env,
    req.workspaceDir,
  );
  for (const dir of effectiveAddDirs) {
    args.push("--add-dir", dir);
  }

  const effectiveTools = resolveEffectiveAllowedTools(req.cli, req.allowedTools, env);
  const approval = resolveEffectiveApprovalMode(req.cli, req.approvalMode, env);

  if (effectiveTools.length > 0) {
    args.push("--allowedTools", effectiveTools.join(","));
  } else if (req.sandbox === "read-only" && !settingsArg && !approval) {
    args.push("--allowedTools", "Read,Glob,Grep,LS");
  }

  if (approval) {
    if (approval.category === "full-auto") {
      args.push("--permission-mode", "bypassPermissions");
    } else if (approval.category === "auto-edit") {
      args.push("--permission-mode", "acceptEdits");
    } else if (approval.category === "read-only") {
      args.push("--permission-mode", "plan");
    } else {
      args.push("--permission-mode", approval.raw);
    }
  } else if (
    req.sandbox === "workspace-write" &&
    (!settingsArg || !claudeSettingsHasDefaultMode(settingsArg))
  ) {
    args.push("--permission-mode", "acceptEdits");
  }

  const extraArgs = resolveEffectiveCliExtraArgs(req.cli, req.cliExtraArgs, env);
  if (extraArgs.length > 0) {
    args.push(...extraArgs);
  }

  return args;
}

export interface ProviderWorkspaceLaunchSpec {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  stdinText?: string;
  stagedPathsToBindReadOnly: string[];
  stagedPathsToBindReadWrite: string[];
}

function buildSettingsInputFromRequest(req: WorkspaceExecutionRequest): ProviderCliSettingsInput {
  return {
    cliSettingsFile: req.cliSettingsFile,
    claudeSettingsFile: req.claudeSettingsFile,
    approvalMode: req.approvalMode,
    allowedTools: req.allowedTools,
    cliExtraArgs: req.cliExtraArgs,
    cliAddDirs: req.cliAddDirs,
    sandboxWriteDirs: req.sandboxWriteDirs,
  };
}

export function resolveProviderWorkspaceLaunch(
  req: WorkspaceExecutionRequest,
  opts?: {
    baseEnv?: NodeJS.ProcessEnv;
    scratchDir?: string;
    schemaPath?: string;
    outPath?: string;
  },
): ProviderWorkspaceLaunchSpec {
  const baseEnv = opts?.baseEnv ?? process.env;
  const getScratchDir = (): string =>
    opts?.scratchDir ?? resolveWritableCliScratchDir(req.workspaceDir, baseEnv);
  const input = buildSettingsInputFromRequest(req);

  if (req.cli === "claude" || req.cli === "glm" || req.cli === "kimi") {
    let cliEnv: NodeJS.ProcessEnv;
    let effectiveModel: string | undefined;
    let includeJsonOutputFormat = true;
    if (req.cli === "claude") {
      const claudeWsEnv = resolveHarnessOpenModelEnv("claude", req.accountProfile, req.model, baseEnv);
      cliEnv = claudeWsEnv.env;
      effectiveModel = claudeWsEnv.effectiveModel;
    } else {
      const isGlm = req.cli === "glm";
      const profEnv = buildProfileAwareEnv(req.cli, req.accountProfile, baseEnv);
      const subKey = isGlm
        ? (profEnv.GLM_CODING_PLAN_KEY ?? profEnv.ZAI_CODING_PLAN_KEY ?? "").trim()
        : (profEnv.KIMI_CODING_PLAN_KEY ?? "").trim();
      const baseUrl = (
        isGlm
          ? profEnv.GLM_BASE_URL?.trim() || "https://api.z.ai/api/anthropic"
          : profEnv.KIMI_BASE_URL?.trim() || "https://api.kimi.ai/coding"
      ).replace(/\/+$/, "");
      cliEnv = {
        ...profEnv,
        ANTHROPIC_BASE_URL: baseUrl,
        ANTHROPIC_AUTH_TOKEN: subKey,
      };
      effectiveModel = req.model?.trim() || (isGlm ? "glm-5" : "kimi-k2-coding");
      includeJsonOutputFormat = false;
    }
    const prepared = prepareProviderCliConfig({
      cli: req.cli,
      sandbox: req.sandbox,
      workspaceDir: req.workspaceDir,
      baseEnv: cliEnv,
      input,
      getScratchDir,
    });
    const args = resolveClaudeWorkspaceArgs(
      req,
      prepared.env,
      effectiveModel,
      includeJsonOutputFormat,
    );
    return {
      command: "claude",
      args,
      env: prepared.env,
      stdinText: req.prompt,
      stagedPathsToBindReadOnly: prepared.stagedPathsToBindReadOnly,
      stagedPathsToBindReadWrite: prepared.stagedPathsToBindReadWrite,
    };
  }

  if (req.cli === "codex") {
    const codexWsEnv = resolveHarnessOpenModelEnv("codex", req.accountProfile, req.model, baseEnv);
    const prepared = prepareProviderCliConfig({
      cli: "codex",
      sandbox: req.sandbox,
      workspaceDir: req.workspaceDir,
      baseEnv: codexWsEnv.env,
      input,
      getScratchDir,
    });
    const approval = resolveEffectiveApprovalMode("codex", req.approvalMode, prepared.env);
    const effectiveSandbox: SandboxMode =
      approval?.category === "read-only" ? "read-only" : req.sandbox;
    const args = [
      "exec",
      "-s",
      effectiveSandbox,
      "--skip-git-repo-check",
      "--color",
      "never",
      "-C",
      req.workspaceDir,
      ...prepared.addDirArgs,
    ];
    if (codexWsEnv.effectiveModel) {
      args.push("-m", codexWsEnv.effectiveModel);
    }
    if (req.outputSchema && opts?.schemaPath) {
      fs.writeFileSync(opts.schemaPath, JSON.stringify(req.outputSchema, null, 2), "utf8");
      args.push("--output-schema", opts.schemaPath);
    }
    args.push(...prepared.extraArgs);
    if (opts?.outPath) {
      args.push("-o", opts.outPath);
    }
    args.push("-");
    return {
      command: "codex",
      args,
      env: prepared.env,
      stdinText: req.prompt,
      stagedPathsToBindReadOnly: prepared.stagedPathsToBindReadOnly,
      stagedPathsToBindReadWrite: prepared.stagedPathsToBindReadWrite,
    };
  }

  if (req.cli === "gemini") {
    const instruction = req.outputSchema
      ? `Follow GEMINI.md and the task on stdin. Respond ONLY with valid JSON matching this schema: ${JSON.stringify(req.outputSchema)}`
      : "Follow GEMINI.md and complete the operational task provided on stdin.";
    const geminiBaseEnv: NodeJS.ProcessEnv = {
      ...buildProfileAwareEnv("gemini", req.accountProfile, baseEnv),
      BROWSER: "none",
      GEMINI_CLI_TRUST_WORKSPACE: "true",
    };
    const prepared = prepareProviderCliConfig({
      cli: "gemini",
      sandbox: req.sandbox,
      workspaceDir: req.workspaceDir,
      baseEnv: geminiBaseEnv,
      input,
      getScratchDir,
    });
    const args = ["-p", instruction, "--output-format", "json"];
    if (req.model) {
      args.push("-m", req.model);
    }
    const allowedTools = resolveEffectiveAllowedTools("gemini", req.allowedTools, prepared.env);
    const approval = resolveEffectiveApprovalMode("gemini", req.approvalMode, prepared.env);
    if (allowedTools.length > 0) {
      args.push("--allowed-tools", allowedTools.join(","));
    }
    if (approval) {
      if (approval.category === "full-auto") {
        args.push("--approval-mode", "yolo");
      } else if (approval.category === "auto-edit") {
        args.push("--approval-mode", "auto_edit");
      } else if (approval.category === "read-only" && allowedTools.length === 0) {
        args.push("--allowed-tools", "read_file,list_directory,glob,search_file_content");
      } else if (approval.category === "custom") {
        args.push("--approval-mode", approval.raw);
      }
    } else if (allowedTools.length === 0) {
      if (req.sandbox === "workspace-write") {
        args.push("--approval-mode", "auto_edit");
      } else {
        args.push("--allowed-tools", "read_file,list_directory,glob,search_file_content");
      }
    }
    args.push(...prepared.addDirArgs, ...prepared.extraArgs);
    return {
      command: "gemini",
      args,
      env: prepared.env,
      stdinText: req.prompt,
      stagedPathsToBindReadOnly: prepared.stagedPathsToBindReadOnly,
      stagedPathsToBindReadWrite: prepared.stagedPathsToBindReadWrite,
    };
  }

  const promptText =
    req.outputSchema && req.cli !== "agy"
      ? `${req.prompt}\n\nRespond ONLY with valid JSON matching: ${JSON.stringify(req.outputSchema)}`
      : req.prompt;

  if (req.cli === "grok" || req.cli === "muse") {
    const profEnv = buildProfileAwareEnv(req.cli, req.accountProfile, baseEnv);
    const prepared = prepareProviderCliConfig({
      cli: req.cli,
      sandbox: req.sandbox,
      workspaceDir: req.workspaceDir,
      baseEnv: profEnv,
      input,
      getScratchDir,
    });
    const approval = resolveEffectiveApprovalMode(req.cli, req.approvalMode, prepared.env);
    const autoApprove =
      approval?.category === "full-auto" ||
      (approval?.category !== "read-only" && req.sandbox === "workspace-write");
    const args: string[] = [];
    if (autoApprove) {
      args.push(req.cli === "grok" ? "--always-approve" : "--yolo");
    }
    if (req.model) args.push("-m", req.model);
    args.push(...prepared.extraArgs, "-p", promptText);
    return {
      command: req.cli,
      args,
      env: prepared.env,
      stagedPathsToBindReadOnly: prepared.stagedPathsToBindReadOnly,
      stagedPathsToBindReadWrite: prepared.stagedPathsToBindReadWrite,
    };
  }

  if (req.cli === "opencode") {
    const openCodeWs = resolveHarnessOpenModelEnv("opencode", req.accountProfile, req.model, baseEnv);
    const prepared = prepareProviderCliConfig({
      cli: "opencode",
      sandbox: req.sandbox,
      workspaceDir: req.workspaceDir,
      baseEnv: openCodeWs.env,
      input,
      getScratchDir,
    });
    const args = ["run"];
    if (openCodeWs.effectiveModel) args.push("-m", openCodeWs.effectiveModel);
    args.push(...prepared.extraArgs, promptText);
    return {
      command: "opencode",
      args,
      env: prepared.env,
      stagedPathsToBindReadOnly: prepared.stagedPathsToBindReadOnly,
      stagedPathsToBindReadWrite: prepared.stagedPathsToBindReadWrite,
    };
  }

  if (req.cli === "agy") {
    const agyBaseEnv = buildProfileAwareEnv("agy", req.accountProfile, baseEnv);
    const prepared = prepareProviderCliConfig({
      cli: "agy",
      sandbox: req.sandbox,
      workspaceDir: req.workspaceDir,
      baseEnv: agyBaseEnv,
      input,
      getScratchDir,
    });
    const args = ["-p", req.prompt, "--sandbox"];
    if (req.model) args.push("--model", req.model);
    if (req.outputSchema && opts?.schemaPath) {
      fs.writeFileSync(opts.schemaPath, JSON.stringify(req.outputSchema, null, 2), "utf8");
      args.push("--json-schema", opts.schemaPath);
    }
    args.push(...prepared.extraArgs);
    return {
      command: "agy",
      args,
      env: prepared.env,
      stagedPathsToBindReadOnly: prepared.stagedPathsToBindReadOnly,
      stagedPathsToBindReadWrite: prepared.stagedPathsToBindReadWrite,
    };
  }

  const harnessWs = resolveHarnessOpenModelEnv(req.cli, req.accountProfile, req.model, baseEnv);
  const prepared = prepareProviderCliConfig({
    cli: req.cli,
    sandbox: req.sandbox,
    workspaceDir: req.workspaceDir,
    baseEnv: harnessWs.env,
    input,
    getScratchDir,
  });
  const modelArg = harnessWs.effectiveModel;
  const allowedTools = resolveEffectiveAllowedTools(req.cli, req.allowedTools, prepared.env);
  const approval = resolveEffectiveApprovalMode(req.cli, req.approvalMode, prepared.env);

  let command = req.cli as string;
  let args: string[] = [];

  if (req.cli === "copilot") {
    command = "copilot";
    args = [...prepared.settingsArgs, ...prepared.addDirArgs];
    for (const tool of allowedTools) {
      if (tool !== "*" && !args.includes(tool)) {
        args.push("--allow-tool", tool);
      }
    }
    const wantsAllTools =
      allowedTools.includes("*") ||
      approval?.category === "full-auto" ||
      (approval?.category !== "read-only" &&
        req.sandbox === "workspace-write" &&
        allowedTools.length === 0 &&
        !args.includes("--allow-tool"));
    if (wantsAllTools) {
      args.push("--allow-all-tools");
    }
    if (modelArg) args.push("--model", modelArg);
    args.push(...prepared.extraArgs, "-p", promptText);
  } else if (req.cli === "kiro") {
    command = "kiro-cli";
    args = ["chat", "--no-interactive"];
    if (allowedTools.length > 0 && !allowedTools.includes("*")) {
      args.push("--trust-tools", allowedTools.join(","));
    } else if (
      allowedTools.includes("*") ||
      approval?.category === "full-auto" ||
      (approval?.category !== "read-only" && req.sandbox === "workspace-write")
    ) {
      args.push("--trust-all-tools");
    }
    args.push(...prepared.extraArgs, promptText);
  } else if (req.cli === "droid") {
    command = "droid";
    args = ["exec"];
    if (modelArg) args.push("-m", modelArg);
    args.push(...prepared.extraArgs, promptText);
  } else if (req.cli === "hermes") {
    command = "hermes";
    args = ["chat"];
    if (modelArg) args.push("-m", modelArg);
    args.push(...prepared.extraArgs, "-q", promptText);
  } else if (req.cli === "pi") {
    command = "pi";
    args = [];
    if (modelArg) args.push("--model", modelArg);
    args.push(...prepared.extraArgs, "-p", promptText);
  } else if (req.cli === "prime") {
    command = "prime";
    args = [];
    args.push("agent", "run");
    if (modelArg) args.push("--model", modelArg);
    args.push(...prepared.extraArgs, promptText);
  } else {
    command = "qwen";
    args = [...prepared.addDirArgs];
    if (modelArg) args.push("-m", modelArg);
    if (allowedTools.length > 0) {
      args.push("--allowed-tools", allowedTools.join(","));
    }
    if (approval?.category === "full-auto") {
      args.push("--approval-mode", "yolo");
    } else if (approval?.category === "auto-edit") {
      args.push("--approval-mode", "auto_edit");
    }
    args.push(...prepared.extraArgs, "-p", promptText);
  }

  return {
    command,
    args,
    env: prepared.env,
    stagedPathsToBindReadOnly: prepared.stagedPathsToBindReadOnly,
    stagedPathsToBindReadWrite: prepared.stagedPathsToBindReadWrite,
  };
}

function loadLocalWorkspaceDocs(workspaceDir: string): string {
  const parts: string[] = [];
  for (const name of ["AGENTS.md", "CLAUDE.md", "GEMINI.md"]) {
    const p = path.join(workspaceDir, name);
    if (fs.existsSync(p)) {
      parts.push(`=== ${name} ===\n${fs.readFileSync(p, "utf8").trim()}`);
      break;
    }
  }
  const memPath = path.join(workspaceDir, ".memory", "MEMORY.md");
  if (fs.existsSync(memPath)) {
    parts.push(`=== .memory/MEMORY.md ===\n${fs.readFileSync(memPath, "utf8").trim()}`);
  }
  return parts.join("\n\n");
}

export class ProcessSubscriptionCliExecutor implements SubscriptionCliExecutor {
  async checkAuthStatus(cli: CliProvider, accountProfile?: string): Promise<AuthCheckResult> {
    if (cli === "mock") {
      return {
        cli,
        accountProfile,
        authenticated: true,
        detail: "Mock CLI active (no external subscription required)",
        loginHint: "Set AGENT_CLI=claude, codex, or gemini for real runs.",
      };
    }

    const profileEnv = buildProfileAwareEnv(cli, accountProfile);
    const localBrainCheck = resolveHarnessOpenModelEnv(cli, accountProfile);

    if (localBrainCheck.isLocalOpenBrain && (cli === "claude" || cli === "codex")) {
      const ollamaUrl = resolveOllamaBaseUrl();
      try {
        const models = await fetchFirstOllamaModel(ollamaUrl);
        return {
          cli,
          accountProfile,
          authenticated: models.length > 0,
          detail:
            models.length > 0
              ? `${cli} harness paired with loopback Ollama at ${ollamaUrl} (${localBrainCheck.effectiveModel ?? models[0]})`
              : `${cli} harness paired with ${ollamaUrl}, but no open-weight models pulled yet`,
          loginHint: `Pull your open-weight model with \`ollama pull ${localBrainCheck.effectiveModel ?? "qwen2.5-coder:7b"}\`.`,
        };
      } catch (err) {
        return {
          cli,
          accountProfile,
          authenticated: false,
          detail: `Loopback Ollama for ${cli} not reachable at ${ollamaUrl}: ${err instanceof Error ? err.message : String(err)}`,
          loginHint: "Run `ollama serve` on 127.0.0.1:11434 and pull your configured AGENT_OPEN_MODEL.",
        };
      }
    }

    if (cli === "claude") {
      if (profileEnv.CLAUDE_CODE_OAUTH_TOKEN?.trim()) {
        return {
          cli,
          accountProfile,
          authenticated: true,
          detail: `CLAUDE_CODE_OAUTH_TOKEN configured${accountProfile ? ` (profile: ${accountProfile})` : ""}`,
          loginHint: "Run `./deploy/connect-subscription.sh --switch --cli claude` to switch accounts.",
        };
      }
      try {
        const res = await runCommandWithStdin("claude", ["auth", "status"], {
          cwd: process.cwd(),
          timeoutMs: 15_000,
          env: profileEnv,
        });
        const combined = `${res.stdout}\n${res.stderr}`.trim();
        let loggedIn = res.exitCode === 0;
        try {
          const parsed = JSON.parse(res.stdout) as { loggedIn?: boolean };
          if (typeof parsed.loggedIn === "boolean") {
            loggedIn = parsed.loggedIn;
          }
        } catch {
          // Non-JSON status output on older versions; rely on exit code
        }
        return {
          cli,
          accountProfile,
          authenticated: loggedIn,
          detail: combined.slice(0, 240) || (loggedIn ? "Authenticated" : "Not logged in"),
          loginHint:
            "Local: `claude auth login` | Cloud: `./deploy/connect-subscription.sh --cli claude`",
        };
      } catch (err) {
        return {
          cli,
          accountProfile,
          authenticated: false,
          detail: err instanceof Error ? err.message : String(err),
          loginHint: "Install with `npm install -g @anthropic-ai/claude-code` and run `claude auth login`.",
        };
      }
    }

    if (cli === "codex") {
      try {
        const res = await runCommandWithStdin("codex", ["login", "status"], {
          cwd: process.cwd(),
          timeoutMs: 15_000,
          env: profileEnv,
        });
        const combined = `${res.stdout}\n${res.stderr}`.trim();
        return {
          cli,
          accountProfile,
          authenticated: res.exitCode === 0,
          detail: combined.slice(0, 240) || (res.exitCode === 0 ? "Authenticated" : "Not logged in"),
          loginHint:
            "Local: `codex login` | Cloud: `./deploy/connect-subscription.sh --cli codex`",
        };
      } catch (err) {
        return {
          cli,
          accountProfile,
          authenticated: false,
          detail: err instanceof Error ? err.message : String(err),
          loginHint: "Install with `npm install -g @openai/codex` and run `codex login --device-auth`.",
        };
      }
    }

    if (cli === "gemini") {
      const geminiBaseHome = profileEnv.GEMINI_CLI_HOME?.trim() || os.homedir();
      const oauthCredsPath = path.join(geminiBaseHome, ".gemini", "oauth_creds.json");
      const hasOauthFile = fs.existsSync(oauthCredsPath);
      try {
        const res = await runCommandWithStdin("gemini", ["--version"], {
          cwd: process.cwd(),
          timeoutMs: 10_000,
        });
        if (res.exitCode !== 0) {
          return {
            cli,
            authenticated: false,
            detail: `gemini CLI exited ${res.exitCode}: ${res.stderr.trim().slice(0, 180)}`,
            loginHint: "Install with `npm install -g @google/gemini-cli` and run `gemini` to sign in with Google.",
          };
        }
        return {
          cli,
          authenticated: hasOauthFile,
          detail: hasOauthFile
            ? `Gemini CLI (${res.stdout.trim()}) authenticated via Google OAuth (${oauthCredsPath})`
            : `Gemini CLI (${res.stdout.trim()}) installed, but no Google OAuth session found at ${oauthCredsPath}`,
          loginHint:
            "Local: run `gemini` and choose 'Login with Google' | Cloud: `./deploy/connect-subscription.sh --cli gemini`",
        };
      } catch (err) {
        return {
          cli,
          authenticated: false,
          detail: err instanceof Error ? err.message : String(err),
          loginHint: "Install with `npm install -g @google/gemini-cli` and run `gemini` to sign in with Google.",
        };
      }
    }

    if (cli === "ollama") {
      const baseUrl = resolveOllamaBaseUrl();
      try {
        const models = await fetchFirstOllamaModel(baseUrl);
        return {
          cli,
          authenticated: models.length > 0,
          detail:
            models.length > 0
              ? `Ollama reachable at ${baseUrl} (${models.slice(0, 4).join(", ")})`
              : `Ollama reachable at ${baseUrl}, but no open-source models pulled yet`,
          loginHint:
            "Run `ollama serve` and pull any open-source model (e.g. `ollama pull llama3.3` or `ollama pull qwen3`).",
        };
      } catch (err) {
        return {
          cli,
          authenticated: false,
          detail: `Ollama not reachable at ${baseUrl}: ${err instanceof Error ? err.message : String(err)}`,
          loginHint:
            "Install Ollama (https://ollama.com), run `ollama serve`, and pull a model (`ollama pull llama3.3`).",
        };
      }
    }

    if (cli === "openai-compat") {
      const baseUrl = resolveOpenAiCompatBaseUrl();
      const headers: Record<string, string> = { Accept: "application/json" };
      const apiKey = process.env.OPENAI_COMPAT_API_KEY?.trim();
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      try {
        const resp = await fetch(`${baseUrl}/models`, {
          headers,
          signal: AbortSignal.timeout(6_000),
        });
        if (!resp.ok) {
          return {
            cli,
            authenticated: false,
            detail: `Endpoint ${baseUrl}/models returned HTTP ${resp.status}`,
            loginHint:
              "Set OPENAI_COMPAT_BASE_URL (e.g. vLLM, LM Studio, llama.cpp, OpenRouter) and optional OPENAI_COMPAT_API_KEY.",
          };
        }
        return {
          cli,
          authenticated: true,
          detail: `OpenAI-compatible model server reachable at ${baseUrl}`,
          loginHint: "Configure OPENAI_COMPAT_BASE_URL and AGENT_MODEL in agent.config.env.",
        };
      } catch (err) {
        return {
          cli,
          authenticated: false,
          detail: `Could not reach ${baseUrl}/models: ${err instanceof Error ? err.message : String(err)}`,
          loginHint:
            "Start your local/self-hosted server (vLLM, LM Studio, llama.cpp) or set OPENAI_COMPAT_BASE_URL.",
        };
      }
    }

    if (cli === "grok") {
      if (profileEnv.GROK_OAUTH_TOKEN?.trim()) {
        return {
          cli,
          accountProfile,
          authenticated: true,
          detail: `GROK_OAUTH_TOKEN configured${accountProfile ? ` (profile: ${accountProfile})` : ""}`,
          loginHint: "Run `grok login` to switch SuperGrok / X Premium+ accounts.",
        };
      }
      const grokHome = profileEnv.GROK_HOME?.trim() || path.join(os.homedir(), ".grok");
      const hasSession =
        fs.existsSync(path.join(grokHome, "auth.json")) ||
        fs.existsSync(path.join(grokHome, "credentials.json"));
      try {
        const res = await runCommandWithStdin("grok", ["--version"], {
          cwd: process.cwd(),
          timeoutMs: 10_000,
          env: profileEnv,
        });
        return {
          cli,
          accountProfile,
          authenticated: res.exitCode === 0 && (hasSession || res.stdout.trim().length > 0),
          detail:
            `${res.stdout}\n${res.stderr}`.trim().slice(0, 200) ||
            (hasSession ? "Grok Build CLI authenticated" : "Grok Build CLI installed"),
          loginHint:
            "Install xAI Grok Build (`npm install -g @xai-official/grok`) and run `grok login`.",
        };
      } catch (err) {
        return {
          cli,
          accountProfile,
          authenticated: false,
          detail: err instanceof Error ? err.message : String(err),
          loginHint:
            "Install xAI Grok Build (`npm install -g @xai-official/grok`) and run `grok login`.",
        };
      }
    }

    if (cli === "muse") {
      if (profileEnv.MUSE_OAUTH_TOKEN?.trim()) {
        return {
          cli,
          accountProfile,
          authenticated: true,
          detail: `MUSE_OAUTH_TOKEN configured${accountProfile ? ` (profile: ${accountProfile})` : ""}`,
          loginHint: "Run `muse login` to switch Meta Muse Code accounts.",
        };
      }
      const museHome = profileEnv.MUSE_HOME?.trim() || path.join(os.homedir(), ".muse");
      const hasSession =
        fs.existsSync(path.join(museHome, "auth.json")) ||
        fs.existsSync(path.join(museHome, "credentials.json"));
      try {
        const res = await runCommandWithStdin("muse", ["--version"], {
          cwd: process.cwd(),
          timeoutMs: 10_000,
          env: profileEnv,
        });
        return {
          cli,
          accountProfile,
          authenticated: res.exitCode === 0 && (hasSession || res.stdout.trim().length > 0),
          detail:
            `${res.stdout}\n${res.stderr}`.trim().slice(0, 200) ||
            (hasSession ? "Meta Muse Code CLI authenticated" : "Meta Muse Code CLI installed"),
          loginHint: "Install Meta Muse Code CLI (`muse`) and run `muse login`.",
        };
      } catch (err) {
        return {
          cli,
          accountProfile,
          authenticated: false,
          detail: err instanceof Error ? err.message : String(err),
          loginHint: "Install Meta Muse Code CLI (`muse`) and run `muse login`.",
        };
      }
    }

    if (cli === "glm") {
      const glmKey = (profileEnv.GLM_CODING_PLAN_KEY ?? profileEnv.ZAI_CODING_PLAN_KEY ?? "").trim();
      const baseUrl = (profileEnv.GLM_BASE_URL?.trim() || "https://api.z.ai/api/anthropic").replace(/\/+$/, "");
      return {
        cli,
        accountProfile,
        authenticated: Boolean(glmKey),
        detail: glmKey
          ? `Z.ai GLM Coding Plan configured for ${baseUrl}`
          : "GLM_CODING_PLAN_KEY not set for flat-rate Z.ai Coding Plan",
        loginHint:
          "Set GLM_CODING_PLAN_KEY in .secrets.env (flat-rate https://api.z.ai/api/anthropic subscription; avoid metered api.z.ai/api/paas/v4 keys).",
      };
    }

    if (cli === "kimi") {
      const kimiKey = (profileEnv.KIMI_CODING_PLAN_KEY ?? "").trim();
      const baseUrl = (profileEnv.KIMI_BASE_URL?.trim() || "https://api.kimi.ai/coding").replace(/\/+$/, "");
      if (kimiKey) {
        return {
          cli,
          accountProfile,
          authenticated: true,
          detail: `Moonshot Kimi Code subscription configured for ${baseUrl}`,
          loginHint: "Update KIMI_CODING_PLAN_KEY in .secrets.env to switch Kimi Code seats.",
        };
      }
      try {
        const res = await runCommandWithStdin("kimi", ["--version"], {
          cwd: process.cwd(),
          timeoutMs: 10_000,
          env: profileEnv,
        });
        return {
          cli,
          accountProfile,
          authenticated: res.exitCode === 0,
          detail: `${res.stdout}\n${res.stderr}`.trim().slice(0, 200) || "Kimi Code CLI installed",
          loginHint: "Set KIMI_CODING_PLAN_KEY or run `kimi login`.",
        };
      } catch (err) {
        return {
          cli,
          accountProfile,
          authenticated: false,
          detail: err instanceof Error ? err.message : String(err),
          loginHint:
            "Set KIMI_CODING_PLAN_KEY for https://api.kimi.ai/coding or install Kimi Code CLI (`kimi`).",
        };
      }
    }

    if (cli === "ergo") {
      const allowBedrock = ["1", "true", "yes"].includes(
        (profileEnv.ALLOW_BEDROCK_BILLING ?? "").trim().toLowerCase(),
      );
      const ergoUrl = profileEnv.ERGO_BASE_URL?.trim();
      if (ergoUrl || allowBedrock) {
        return {
          cli,
          accountProfile,
          authenticated: true,
          detail: ergoUrl
            ? `Amazon Ergo-1.0 VPC endpoint configured (${ergoUrl})`
            : "Amazon Ergo-1.0 enabled via AWS Bedrock (ALLOW_BEDROCK_BILLING=true)",
          loginHint: "Configure AWS_REGION + ALLOW_BEDROCK_BILLING=true or ERGO_BASE_URL.",
        };
      }
      try {
        const res = await runCommandWithStdin("kiro-cli", ["--version"], {
          cwd: process.cwd(),
          timeoutMs: 10_000,
          env: profileEnv,
        });
        return {
          cli,
          accountProfile,
          authenticated: res.exitCode === 0,
          detail: `${res.stdout}\n${res.stderr}`.trim().slice(0, 200) || "AWS Kiro CLI ready for Amazon Ergo-1.0",
          loginHint:
            "Sign in with AWS Kiro flat-rate subscription (`kiro-cli login`), set ERGO_BASE_URL (enterprise vLLM), or opt in to AWS Bedrock (`ALLOW_BEDROCK_BILLING=true`).",
        };
      } catch {
        return {
          cli,
          accountProfile,
          authenticated: false,
          detail: "Amazon Ergo-1.0 requires AWS Kiro subscription, ERGO_BASE_URL, or ALLOW_BEDROCK_BILLING=true",
          loginHint:
            "Install `kiro-cli` for flat-rate Amazon Ergo-1.0, set ERGO_BASE_URL, or set ALLOW_BEDROCK_BILLING=true for AWS Bedrock.",
        };
      }
    }

    if (cli === "copilot" || cli === "kiro" || cli === "droid" || cli === "hermes" || cli === "pi" || cli === "prime" || cli === "qwen") {
      const binMap: Record<string, { bin: string; hint: string }> = {
        copilot: {
          bin: "copilot",
          hint: "Install GitHub Copilot CLI (`npm install -g @github/copilot`) and run `copilot login`.",
        },
        kiro: {
          bin: "kiro-cli",
          hint: "Install AWS Kiro CLI (`kiro-cli`) and run `kiro-cli login`.",
        },
        droid: {
          bin: "droid",
          hint: "Install Factory Droid CLI (`droid`) and authenticate via `droid login`.",
        },
        hermes: {
          bin: "hermes",
          hint: "Install Nous Hermes Agent (`hermes-agent`) and run `hermes setup`.",
        },
        pi: {
          bin: "pi",
          hint: "Install Pi Coding Agent (`npm install -g @mariozechner/pi-coding-agent`).",
        },
        prime: {
          bin: "prime",
          hint: "Install Prime Intellect CLI (`uv tool install prime` / `prime-agent`) and run `prime login`.",
        },
        qwen: {
          bin: "qwen",
          hint: "Install Qwen Code / QM CLI (`npm install -g @qwen-code/qwen-code`) and authenticate.",
        },
      };
      const entry = binMap[cli]!;
      try {
        const res = await runCommandWithStdin(entry.bin, ["--version"], {
          cwd: process.cwd(),
          timeoutMs: 10_000,
          env: profileEnv,
        });
        return {
          cli,
          accountProfile,
          authenticated: res.exitCode === 0,
          detail: `${res.stdout}\n${res.stderr}`.trim().slice(0, 200) || `${entry.bin} installed`,
          loginHint: entry.hint,
        };
      } catch (err) {
        return {
          cli,
          accountProfile,
          authenticated: false,
          detail: err instanceof Error ? err.message : String(err),
          loginHint: entry.hint,
        };
      }
    }

    if (cli === "opencode") {
      try {
        const res = await runCommandWithStdin("opencode", ["--version"], {
          cwd: process.cwd(),
          timeoutMs: 10_000,
        });
        return {
          cli,
          authenticated: res.exitCode === 0,
          detail: `${res.stdout}\n${res.stderr}`.trim().slice(0, 200) || "OpenCode CLI installed",
          loginHint:
            "Install OpenCode (`npm install -g opencode-ai`) and configure your preferred provider/open-source model.",
        };
      } catch (err) {
        return {
          cli,
          authenticated: false,
          detail: err instanceof Error ? err.message : String(err),
          loginHint: "Install OpenCode (`npm install -g opencode-ai`).",
        };
      }
    }

    // agy
    try {
      const res = await runCommandWithStdin("agy", ["--version"], {
        cwd: process.cwd(),
        timeoutMs: 10_000,
      });
      return {
        cli,
        authenticated: res.exitCode === 0,
        detail: `${res.stdout}\n${res.stderr}`.trim().slice(0, 200),
        loginHint: "Ensure `agy` is installed and signed in.",
      };
    } catch (err) {
      return {
        cli,
        authenticated: false,
        detail: err instanceof Error ? err.message : String(err),
        loginHint: "Install and authenticate the Antigravity CLI (`agy`).",
      };
    }
  }

  async executeStructured(req: StructuredExecutionRequest): Promise<unknown> {
    return sandboxExecutionStore.run(
      { cli: req.cli, sandboxMode: "read-only" },
      () => this.executeStructuredInner(req),
    );
  }

  private async executeStructuredInner(req: StructuredExecutionRequest): Promise<unknown> {
    if (req.cli === "mock") {
      return new MockSubscriptionCliExecutor().executeStructured(req);
    }

    const timeoutMs = req.timeoutMs ?? 300_000;
    const scratchDir = resolveWritableCliScratchDir(req.workDir);
    const currentCtx = sandboxExecutionStore.getStore();
    if (currentCtx && !scratchDir.startsWith(`${path.resolve(req.workDir)}${path.sep}`)) {
      currentCtx.scratchDir = scratchDir;
    }
    const schemaPath = path.join(scratchDir, `schema-${process.pid}-${Date.now()}.json`);
    const outPath = path.join(scratchDir, `out-${process.pid}-${Date.now()}.json`);
    fs.writeFileSync(schemaPath, JSON.stringify(req.schema, null, 2), "utf8");

    try {
      if (req.cli === "codex") {
        const args = [
          "exec",
          "-s",
          "read-only",
          "--skip-git-repo-check",
          "--ephemeral",
          "--color",
          "never",
        ];
        if (req.model) {
          args.push("-m", req.model);
        }
        if (req.reasoningEffort) {
          args.push("-c", `model_reasoning_effort="${req.reasoningEffort}"`);
        }
        args.push("--output-schema", schemaPath, "-o", outPath, "-");

        const codexExecEnv = resolveHarnessOpenModelEnv("codex", req.accountProfile, req.model);
        if (codexExecEnv.effectiveModel && !req.model) {
          args.splice(args.length - 3, 0, "-m", codexExecEnv.effectiveModel);
        } else if (codexExecEnv.effectiveModel && req.model && codexExecEnv.effectiveModel !== req.model) {
          const mIdx = args.indexOf("-m");
          if (mIdx >= 0 && mIdx + 1 < args.length) args[mIdx + 1] = codexExecEnv.effectiveModel;
        }

        const res = await runCommandWithStdin("codex", args, {
          cwd: req.workDir,
          stdinText: req.prompt,
          timeoutMs,
          env: codexExecEnv.env,
        });
        if (res.exitCode !== 0) {
          const partial = fs.existsSync(outPath) ? fs.readFileSync(outPath, "utf8") : res.stdout;
          throw new CliExecutionError({
            message: `codex exec failed (exit ${res.exitCode}): ${summarizeCliFailureDetail(res.stderr, partial)}`,
            cli: "codex",
            accountProfile: req.accountProfile,
            exitCode: res.exitCode,
            partialStdout: partial,
            stderr: res.stderr,
          });
        }
        if (!fs.existsSync(outPath)) {
          throw new Error("codex exec did not write output file");
        }
        return JSON.parse(fs.readFileSync(outPath, "utf8").trim());
      }

      if (req.cli === "claude") {
        const compactSchema = JSON.stringify(req.schema);
        const args = [
          "-p",
          "--output-format",
          "json",
          "--json-schema",
          compactSchema,
          "--tools",
          "",
        ];
        const claudeExecEnv = resolveHarnessOpenModelEnv("claude", req.accountProfile, req.model);
        if (claudeExecEnv.effectiveModel) {
          args.push("--model", claudeExecEnv.effectiveModel);
        }

        const res = await runCommandWithStdin("claude", args, {
          cwd: req.workDir,
          stdinText: req.prompt,
          timeoutMs,
          env: claudeExecEnv.env,
        });
        if (res.exitCode !== 0) {
          throw new CliExecutionError({
            message: `claude -p failed (exit ${res.exitCode}): ${summarizeCliFailureDetail(res.stderr, res.stdout)}`,
            cli: "claude",
            accountProfile: req.accountProfile,
            exitCode: res.exitCode,
            partialStdout: res.stdout,
            stderr: res.stderr,
          });
        }
        const parsed = extractJsonFromCliOutput(res.stdout) as Record<string, unknown>;
        if (parsed && typeof parsed === "object" && parsed.is_error === true) {
          throw new CliExecutionError({
            message: `claude -p returned error: ${summarizeCliFailureDetail(res.stderr, res.stdout)}`,
            cli: "claude",
            accountProfile: req.accountProfile,
            exitCode: 1,
            partialStdout: res.stdout,
            stderr: res.stderr,
          });
        }
        if (
          parsed &&
          typeof parsed === "object" &&
          "structured_output" in parsed &&
          parsed.structured_output !== undefined
        ) {
          return parsed.structured_output;
        }
        return parsed;
      }

      if (req.cli === "gemini") {
        const compactSchema = JSON.stringify(req.schema);
        const schemaInstruction = `Read the rubric and item packets from stdin. Do NOT invoke any tools or shell commands. Output ONLY a single valid JSON object conforming strictly to this JSON Schema (no markdown fences, no prose): ${compactSchema}`;
        const args = ["-p", schemaInstruction, "--output-format", "json"];
        if (req.model) {
          args.push("-m", req.model);
        }
        const env = {
          ...buildProfileAwareEnv("gemini", req.accountProfile),
          BROWSER: "none",
          GEMINI_CLI_TRUST_WORKSPACE: "true",
        };

        const res = await runCommandWithStdin("gemini", args, {
          cwd: req.workDir,
          stdinText: req.prompt,
          timeoutMs,
          env,
        });
        if (res.exitCode !== 0) {
          throw new CliExecutionError({
            message: `gemini -p failed (exit ${res.exitCode}): ${summarizeCliFailureDetail(res.stderr, res.stdout)}`,
            cli: "gemini",
            accountProfile: req.accountProfile,
            exitCode: res.exitCode,
            partialStdout: res.stdout,
            stderr: res.stderr,
          });
        }
        const envelope = extractJsonFromCliOutput(res.stdout) as Record<string, unknown>;
        if (typeof envelope.response === "string") {
          return extractJsonFromCliOutput(envelope.response);
        }
        return envelope;
      }

      if (req.cli === "ollama") {
        const baseUrl = resolveOllamaBaseUrl();
        let model = req.model?.trim() || process.env.AGENT_MODEL?.trim() || "";
        if (!model) {
          const installed = await fetchFirstOllamaModel(baseUrl);
          model = installed[0] ?? "llama3.3";
        }
        const resp = await fetch(`${baseUrl}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model,
            stream: false,
            format: req.schema,
            messages: [
              {
                role: "system",
                content:
                  "Respond strictly with a single valid JSON object conforming to the requested JSON schema.",
              },
              { role: "user", content: req.prompt },
            ],
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!resp.ok) {
          throw new Error(`Ollama /api/chat returned HTTP ${resp.status}`);
        }
        const body = (await resp.json()) as { message?: { content?: string } };
        return extractJsonFromCliOutput(body.message?.content ?? "");
      }

      if (req.cli === "openai-compat") {
        const baseUrl = resolveOpenAiCompatBaseUrl();
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        const apiKey = process.env.OPENAI_COMPAT_API_KEY?.trim();
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

        let model = req.model?.trim() || process.env.AGENT_MODEL?.trim() || "";
        if (!model) {
          try {
            const modelsResp = await fetch(`${baseUrl}/models`, {
              headers,
              signal: AbortSignal.timeout(5_000),
            });
            if (modelsResp.ok) {
              const modelsJson = (await modelsResp.json()) as { data?: Array<{ id?: string }> };
              model = modelsJson.data?.[0]?.id ?? "local-model";
            }
          } catch {
            model = "local-model";
          }
        }

        const sendChat = async (useStrictJsonSchema: boolean): Promise<Response> =>
          fetch(`${baseUrl}/chat/completions`, {
            method: "POST",
            headers,
            body: JSON.stringify({
              model: model || "local-model",
              temperature: 0.1,
              response_format: useStrictJsonSchema
                ? {
                    type: "json_schema",
                    json_schema: {
                      name: "liftoff_structured_output",
                      strict: true,
                      schema: req.schema,
                    },
                  }
                : { type: "json_object" },
              messages: [
                {
                  role: "system",
                  content: `Output ONLY valid JSON conforming strictly to this JSON Schema: ${JSON.stringify(req.schema)}`,
                },
                { role: "user", content: req.prompt },
              ],
            }),
            signal: AbortSignal.timeout(timeoutMs),
          });

        let resp = await sendChat(true);
        if (resp.status === 400 || resp.status === 422) {
          resp = await sendChat(false);
        }
        if (!resp.ok) {
          throw new Error(`OpenAI-compatible endpoint returned HTTP ${resp.status}`);
        }
        const body = (await resp.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        return extractJsonFromCliOutput(body.choices?.[0]?.message?.content ?? "");
      }

      if (req.cli === "grok") {
        const promptWithSchema = `${req.prompt}\n\nIMPORTANT: Respond ONLY with valid JSON conforming strictly to this JSON Schema (no markdown prose): ${JSON.stringify(req.schema)}`;
        const args: string[] = [];
        if (req.model) {
          args.push("-m", req.model);
        }
        args.push("-p", promptWithSchema);
        const res = await runCommandWithStdin("grok", args, {
          cwd: req.workDir,
          timeoutMs,
          env: buildProfileAwareEnv("grok", req.accountProfile),
        });
        if (res.exitCode !== 0) {
          throw new CliExecutionError({
            message: `grok -p failed (exit ${res.exitCode}): ${res.stderr.trim().slice(0, 400)}`,
            cli: "grok",
            accountProfile: req.accountProfile,
            exitCode: res.exitCode,
            partialStdout: res.stdout,
            stderr: res.stderr,
          });
        }
        return extractJsonFromCliOutput(res.stdout);
      }

      if (req.cli === "muse") {
        const promptWithSchema = `${req.prompt}\n\nIMPORTANT: Respond ONLY with valid JSON conforming strictly to this JSON Schema (no markdown prose): ${JSON.stringify(req.schema)}`;
        const args: string[] = [];
        if (req.model) {
          args.push("-m", req.model);
        }
        args.push("-p", promptWithSchema);
        const res = await runCommandWithStdin("muse", args, {
          cwd: req.workDir,
          timeoutMs,
          env: buildProfileAwareEnv("muse", req.accountProfile),
        });
        if (res.exitCode !== 0) {
          throw new CliExecutionError({
            message: `muse -p failed (exit ${res.exitCode}): ${res.stderr.trim().slice(0, 400)}`,
            cli: "muse",
            accountProfile: req.accountProfile,
            exitCode: res.exitCode,
            partialStdout: res.stdout,
            stderr: res.stderr,
          });
        }
        return extractJsonFromCliOutput(res.stdout);
      }

      if (req.cli === "glm" || req.cli === "kimi") {
        const isGlm = req.cli === "glm";
        const profEnv = buildProfileAwareEnv(req.cli, req.accountProfile);
        const subKey = isGlm
          ? (profEnv.GLM_CODING_PLAN_KEY ?? profEnv.ZAI_CODING_PLAN_KEY ?? "").trim()
          : (profEnv.KIMI_CODING_PLAN_KEY ?? "").trim();
        const baseUrl = (
          isGlm
            ? profEnv.GLM_BASE_URL?.trim() || "https://api.z.ai/api/anthropic"
            : profEnv.KIMI_BASE_URL?.trim() || "https://api.kimi.ai/coding"
        ).replace(/\/+$/, "");
        if (!subKey) {
          throw new CliExecutionError({
            message: isGlm
              ? "GLM_CODING_PLAN_KEY missing for Z.ai GLM Coding Plan endpoint"
              : "KIMI_CODING_PLAN_KEY missing for Moonshot Kimi Code endpoint",
            cli: req.cli,
            accountProfile: req.accountProfile,
            exitCode: 1,
          });
        }
        const model = req.model?.trim() || (isGlm ? "glm-5" : "kimi-k2-coding");
        const resp = await fetch(`${baseUrl}/v1/messages`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": subKey,
            "anthropic-version": "2023-06-01",
          },
          body: JSON.stringify({
            model,
            max_tokens: 4096,
            system: `Respond ONLY with valid JSON conforming strictly to this JSON Schema (no markdown prose): ${JSON.stringify(req.schema)}`,
            messages: [{ role: "user", content: req.prompt }],
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!resp.ok) {
          throw new CliExecutionError({
            message: `${req.cli} subscription endpoint returned HTTP ${resp.status}`,
            cli: req.cli,
            accountProfile: req.accountProfile,
            exitCode: resp.status,
          });
        }
        const body = (await resp.json()) as {
          content?: Array<{ type?: string; text?: string }>;
        };
        const textOut = (body.content ?? [])
          .map((c) => c.text ?? "")
          .join("\n")
          .trim();
        return extractJsonFromCliOutput(textOut);
      }

      if (req.cli === "ergo") {
        const profEnv = buildProfileAwareEnv("ergo", req.accountProfile);
        const ergoUrl = profEnv.ERGO_BASE_URL?.trim();
        const allowBedrock = ["1", "true", "yes"].includes(
          (profEnv.ALLOW_BEDROCK_BILLING ?? "").trim().toLowerCase(),
        );
        if (ergoUrl) {
          const headers: Record<string, string> = { "Content-Type": "application/json" };
          if (profEnv.ERGO_API_KEY?.trim()) {
            headers.Authorization = `Bearer ${profEnv.ERGO_API_KEY.trim()}`;
          }
          const resp = await fetch(`${ergoUrl.replace(/\/+$/, "")}/chat/completions`, {
            method: "POST",
            headers,
            body: JSON.stringify({
              model: req.model?.trim() || "amazon.ergo-1.0",
              temperature: 0.1,
              response_format: { type: "json_object" },
              messages: [
                {
                  role: "system",
                  content: `Output ONLY valid JSON conforming strictly to this JSON Schema: ${JSON.stringify(req.schema)}`,
                },
                { role: "user", content: req.prompt },
              ],
            }),
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (!resp.ok) {
            throw new Error(`Amazon Ergo endpoint returned HTTP ${resp.status}`);
          }
          const body = (await resp.json()) as {
            choices?: Array<{ message?: { content?: string } }>;
          };
          return extractJsonFromCliOutput(body.choices?.[0]?.message?.content ?? "");
        }
        if (allowBedrock) {
          const compactSchema = JSON.stringify(req.schema);
          const res = await runCommandWithStdin(
            "claude",
            ["-p", "--output-format", "json", "--json-schema", compactSchema, "--tools", "", "--model", req.model?.trim() || "amazon.ergo-1.0"],
            {
              cwd: req.workDir,
              stdinText: req.prompt,
              timeoutMs,
              env: { ...profEnv, CLAUDE_CODE_USE_BEDROCK: "1" },
            },
          );
          if (res.exitCode !== 0) {
            throw new CliExecutionError({
              message: `Amazon Ergo Bedrock run failed (exit ${res.exitCode}): ${res.stderr.trim().slice(0, 400)}`,
              cli: "ergo",
              accountProfile: req.accountProfile,
              exitCode: res.exitCode,
              partialStdout: res.stdout,
              stderr: res.stderr,
            });
          }
          return extractJsonFromCliOutput(res.stdout);
        }
        const promptWithSchema = `${req.prompt}\n\nIMPORTANT: Respond ONLY with valid JSON conforming strictly to this JSON Schema: ${JSON.stringify(req.schema)}`;
        const res = await runCommandWithStdin(
          "kiro-cli",
          ["chat", "--no-interactive", "--model", req.model?.trim() || "amazon-ergo-1.0", promptWithSchema],
          { cwd: req.workDir, timeoutMs, env: profEnv },
        );
        if (res.exitCode !== 0) {
          throw new CliExecutionError({
            message: `kiro-cli (Amazon Ergo) failed (exit ${res.exitCode}): ${res.stderr.trim().slice(0, 400)}`,
            cli: "ergo",
            accountProfile: req.accountProfile,
            exitCode: res.exitCode,
            partialStdout: res.stdout,
            stderr: res.stderr,
          });
        }
        return extractJsonFromCliOutput(res.stdout);
      }

      if (req.cli === "opencode") {
        const promptWithSchema = `${req.prompt}\n\nIMPORTANT: Respond ONLY with valid JSON conforming strictly to this JSON Schema (no markdown prose): ${JSON.stringify(req.schema)}`;
        const openCodeEnv = resolveHarnessOpenModelEnv("opencode", req.accountProfile, req.model);
        const args = ["run"];
        if (openCodeEnv.effectiveModel) {
          args.push("-m", openCodeEnv.effectiveModel);
        }
        args.push(promptWithSchema);
        const res = await runCommandWithStdin("opencode", args, {
          cwd: req.workDir,
          timeoutMs,
          env: openCodeEnv.env,
        });
        if (res.exitCode !== 0) {
          throw new Error(`opencode run failed (exit ${res.exitCode}): ${res.stderr.trim().slice(0, 400)}`);
        }
        return extractJsonFromCliOutput(res.stdout);
      }

      if (
        req.cli === "copilot" ||
        req.cli === "kiro" ||
        req.cli === "droid" ||
        req.cli === "hermes" ||
        req.cli === "pi" ||
        req.cli === "prime" ||
        req.cli === "qwen"
      ) {
        const schemaPrompt = `${req.prompt}\n\nRespond ONLY with valid JSON matching this JSON Schema:\n${JSON.stringify(req.schema)}`;
        const harnessExec = resolveHarnessOpenModelEnv(req.cli, req.accountProfile, req.model);
        const profEnv = harnessExec.env;
        const modelArg = harnessExec.effectiveModel;
        let bin = req.cli as string;
        let args: string[] = [];
        if (req.cli === "copilot") {
          bin = "copilot";
          args = ["-p", schemaPrompt];
          if (modelArg) args.push("--model", modelArg);
        } else if (req.cli === "kiro") {
          bin = "kiro-cli";
          args = ["chat", "--no-interactive", schemaPrompt];
        } else if (req.cli === "droid") {
          bin = "droid";
          args = ["exec"];
          if (modelArg) args.push("-m", modelArg);
          args.push(schemaPrompt);
        } else if (req.cli === "hermes") {
          bin = "hermes";
          args = ["chat", "-q", schemaPrompt];
          if (modelArg) args.push("-m", modelArg);
        } else if (req.cli === "pi") {
          bin = "pi";
          args = ["-p", schemaPrompt];
          if (modelArg) args.push("--model", modelArg);
        } else if (req.cli === "prime") {
          bin = "prime";
          args = ["agent", "run", schemaPrompt];
          if (modelArg) args.push("--model", modelArg);
        } else {
          bin = "qwen";
          args = ["-p", schemaPrompt];
          if (modelArg) args.push("-m", modelArg);
        }
        const res = await runCommandWithStdin(bin, args, {
          cwd: req.workDir,
          timeoutMs,
          env: profEnv,
        });
        if (res.exitCode !== 0) {
          throw new CliExecutionError({
            message: `${bin} structured run failed (exit ${res.exitCode}): ${res.stderr.trim().slice(0, 400)}`,
            cli: req.cli,
            accountProfile: req.accountProfile,
            exitCode: res.exitCode,
            partialStdout: res.stdout,
            stderr: res.stderr,
          });
        }
        return extractJsonFromCliOutput(res.stdout);
      }

      // agy
      const args = [
        "-p",
        "Read the instructions and data from stdin and output only JSON matching the schema.",
        "--input-format",
        "text",
        "--sandbox",
        "--json-schema",
        schemaPath,
      ];
      if (req.model) {
        args.push("--model", req.model);
      }
      const res = await runCommandWithStdin("agy", args, {
        cwd: req.workDir,
        stdinText: req.prompt,
        timeoutMs,
      });
      if (res.exitCode !== 0) {
        throw new Error(`agy -p failed (exit ${res.exitCode}): ${res.stderr.trim().slice(0, 400)}`);
      }
      return extractJsonFromCliOutput(res.stdout);
    } finally {
      if (fs.existsSync(schemaPath)) fs.unlinkSync(schemaPath);
      if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
    }
  }

  async executeWorkspaceAgent(req: WorkspaceExecutionRequest): Promise<WorkspaceExecutionResult> {
    return sandboxExecutionStore.run(
      { cli: req.cli, sandboxMode: req.sandbox },
      () => this.executeWorkspaceAgentInner(req),
    );
  }

  private async executeWorkspaceAgentInner(
    req: WorkspaceExecutionRequest,
  ): Promise<WorkspaceExecutionResult> {
    if (req.cli === "mock") {
      return new MockSubscriptionCliExecutor().executeWorkspaceAgent(req);
    }

    const started = Date.now();
    const timeoutMs =
      req.timeoutMs ?? parseWorkspaceTimeoutMs(process.env.AGENT_WORKSPACE_TIMEOUT_MS, 600_000);
    if (!fs.existsSync(req.workspaceDir)) {
      fs.mkdirSync(req.workspaceDir, { recursive: true });
    }
    const scratchDir = resolveWritableCliScratchDir(req.workspaceDir);
    const currentCtx = sandboxExecutionStore.getStore();
    if (currentCtx && !scratchDir.startsWith(`${path.resolve(req.workspaceDir)}${path.sep}`)) {
      currentCtx.scratchDir = scratchDir;
    }
    const schemaPath = path.join(scratchDir, `ws-schema-${process.pid}-${Date.now()}.json`);
    const outPath = path.join(scratchDir, `ws-out-${process.pid}-${Date.now()}.txt`);
    const storageBridgeCfg = resolveWorkspaceStorageBridgeConfig(
      process.env,
      req.workspaceStorageAccess,
      req.workspaceStoragePrefixes,
    );
    let activeStorageBridge: ActiveWorkspaceStorageBridge | null = null;
    if (storageBridgeCfg.mode !== "none") {
      const upstreamStorage = req.storageAdapter ?? createStorageAdapter(loadConfig());
      activeStorageBridge = await startScopedWorkspaceStorageBridge({
        storage: upstreamStorage,
        bridgeConfig: storageBridgeCfg,
      });
    }

    const applyStorageBridgeEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
      activeStorageBridge
        ? { ...env, ...activeStorageBridge.childEnvOverrides }
        : env;

    const registerLaunchSandboxBinds = (launch: ProviderWorkspaceLaunchSpec): void => {
      if (!currentCtx) return;
      if (launch.stagedPathsToBindReadOnly.length > 0) {
        currentCtx.extraReadOnlyBinds = [
          ...(currentCtx.extraReadOnlyBinds ?? []),
          ...launch.stagedPathsToBindReadOnly,
        ];
      }
      if (
        launch.stagedPathsToBindReadWrite.length > 0 ||
        (req.sandboxWriteDirs && req.sandboxWriteDirs.length > 0) ||
        Boolean(activeStorageBridge?.bindDir)
      ) {
        currentCtx.extraWriteDirs = [
          ...(currentCtx.extraWriteDirs ?? []),
          ...launch.stagedPathsToBindReadWrite,
          ...(req.sandboxWriteDirs ?? []),
          ...(activeStorageBridge?.bindDir ? [activeStorageBridge.bindDir] : []),
        ];
      }
    };

    try {
      if (req.cli === "codex") {
        const launch = resolveProviderWorkspaceLaunch(req, { scratchDir, schemaPath, outPath });
        registerLaunchSandboxBinds(launch);
        const res = await runCommandWithStdin(launch.command, launch.args, {
          cwd: req.workspaceDir,
          stdinText: launch.stdinText,
          timeoutMs,
          env: applyStorageBridgeEnv(launch.env),
        });
        if (res.exitCode !== 0) {
          const partial = fs.existsSync(outPath) ? fs.readFileSync(outPath, "utf8") : res.stdout;
          throw new CliExecutionError({
            message: `codex workspace exec failed (exit ${res.exitCode}): ${summarizeCliFailureDetail(res.stderr, partial)}`,
            cli: "codex",
            accountProfile: req.accountProfile,
            exitCode: res.exitCode,
            partialStdout: partial,
            stderr: res.stderr,
          });
        }
        const rawText = fs.existsSync(outPath)
          ? fs.readFileSync(outPath, "utf8").trim()
          : res.stdout.trim();
        const structuredOutput = req.outputSchema ? extractJsonFromCliOutput(rawText) : undefined;
        return {
          summaryText: rawText,
          structuredOutput,
          durationMs: Date.now() - started,
        };
      }

      if (req.cli === "claude") {
        const launch = resolveProviderWorkspaceLaunch(req, { scratchDir, schemaPath, outPath });
        registerLaunchSandboxBinds(launch);
        const res = await runCommandWithStdin(launch.command, launch.args, {
          cwd: req.workspaceDir,
          stdinText: launch.stdinText,
          timeoutMs,
          env: applyStorageBridgeEnv(launch.env),
        });
        if (res.exitCode !== 0) {
          throw new CliExecutionError({
            message: `claude workspace run failed (exit ${res.exitCode}): ${summarizeCliFailureDetail(res.stderr, res.stdout)}`,
            cli: "claude",
            accountProfile: req.accountProfile,
            exitCode: res.exitCode,
            partialStdout: res.stdout,
            stderr: res.stderr,
          });
        }
        const envelope = extractJsonFromCliOutput(res.stdout) as Record<string, unknown>;
        if (envelope && typeof envelope === "object" && envelope.is_error === true) {
          throw new CliExecutionError({
            message: `claude workspace returned error: ${summarizeCliFailureDetail(res.stderr, res.stdout)}`,
            cli: "claude",
            accountProfile: req.accountProfile,
            exitCode: 1,
            partialStdout: res.stdout,
            stderr: res.stderr,
          });
        }
        const summaryText =
          typeof envelope.result === "string"
            ? envelope.result
            : JSON.stringify(envelope.structured_output ?? envelope);
        const structuredOutput = req.outputSchema
          ? (envelope.structured_output ?? envelope)
          : undefined;
        return {
          summaryText,
          structuredOutput,
          durationMs: Date.now() - started,
        };
      }

      if (req.cli === "gemini") {
        const launch = resolveProviderWorkspaceLaunch(req, { scratchDir, schemaPath, outPath });
        registerLaunchSandboxBinds(launch);
        const res = await runCommandWithStdin(launch.command, launch.args, {
          cwd: req.workspaceDir,
          stdinText: launch.stdinText,
          timeoutMs,
          env: applyStorageBridgeEnv(launch.env),
        });
        if (res.exitCode !== 0) {
          throw new CliExecutionError({
            message: `gemini workspace run failed (exit ${res.exitCode}): ${summarizeCliFailureDetail(res.stderr, res.stdout)}`,
            cli: "gemini",
            accountProfile: req.accountProfile,
            exitCode: res.exitCode,
            partialStdout: res.stdout,
            stderr: res.stderr,
          });
        }
        const envelope = extractJsonFromCliOutput(res.stdout) as Record<string, unknown>;
        const summaryText =
          typeof envelope.response === "string" ? envelope.response.trim() : res.stdout.trim();
        const structuredOutput = req.outputSchema
          ? extractJsonFromCliOutput(summaryText)
          : undefined;
        return {
          summaryText,
          structuredOutput,
          durationMs: Date.now() - started,
        };
      }

      if (req.cli === "ollama") {
        const baseUrl = resolveOllamaBaseUrl();
        let model = req.model?.trim() || process.env.AGENT_MODEL?.trim() || "";
        if (!model) {
          const installed = await fetchFirstOllamaModel(baseUrl);
          model = installed[0] ?? "llama3.3";
        }
        const wsDocs = loadLocalWorkspaceDocs(req.workspaceDir);
        const combinedPrompt = wsDocs ? `${wsDocs}\n\n=== TASK ===\n${req.prompt}` : req.prompt;

        const resp = await fetch(`${baseUrl}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model,
            stream: false,
            ...(req.outputSchema ? { format: req.outputSchema } : {}),
            messages: [{ role: "user", content: combinedPrompt }],
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!resp.ok) {
          throw new Error(`Ollama workspace chat returned HTTP ${resp.status}`);
        }
        const body = (await resp.json()) as { message?: { content?: string } };
        const summaryText = (body.message?.content ?? "").trim();
        const structuredOutput = req.outputSchema
          ? extractJsonFromCliOutput(summaryText)
          : undefined;
        return {
          summaryText,
          structuredOutput,
          durationMs: Date.now() - started,
        };
      }

      if (req.cli === "openai-compat") {
        const baseUrl = resolveOpenAiCompatBaseUrl();
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        const apiKey = process.env.OPENAI_COMPAT_API_KEY?.trim();
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
        const model = req.model?.trim() || process.env.AGENT_MODEL?.trim() || "local-model";
        const wsDocs = loadLocalWorkspaceDocs(req.workspaceDir);
        const combinedPrompt = wsDocs ? `${wsDocs}\n\n=== TASK ===\n${req.prompt}` : req.prompt;

        const resp = await fetch(`${baseUrl}/chat/completions`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            model,
            temperature: 0.2,
            ...(req.outputSchema ? { response_format: { type: "json_object" } } : {}),
            messages: [
              ...(req.outputSchema
                ? [
                    {
                      role: "system",
                      content: `Respond strictly in JSON matching schema: ${JSON.stringify(req.outputSchema)}`,
                    },
                  ]
                : []),
              { role: "user", content: combinedPrompt },
            ],
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!resp.ok) {
          throw new Error(`OpenAI-compatible workspace call returned HTTP ${resp.status}`);
        }
        const body = (await resp.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const summaryText = (body.choices?.[0]?.message?.content ?? "").trim();
        const structuredOutput = req.outputSchema
          ? extractJsonFromCliOutput(summaryText)
          : undefined;
        return {
          summaryText,
          structuredOutput,
          durationMs: Date.now() - started,
        };
      }

      if (req.cli === "grok" || req.cli === "muse") {
        const launch = resolveProviderWorkspaceLaunch(req, { scratchDir, schemaPath, outPath });
        registerLaunchSandboxBinds(launch);
        const res = await runCommandWithStdin(launch.command, launch.args, {
          cwd: req.workspaceDir,
          timeoutMs,
          env: applyStorageBridgeEnv(launch.env),
        });
        if (res.exitCode !== 0) {
          throw new CliExecutionError({
            message: `${req.cli} workspace run failed (exit ${res.exitCode}): ${summarizeCliFailureDetail(res.stderr, res.stdout)}`,
            cli: req.cli,
            accountProfile: req.accountProfile,
            exitCode: res.exitCode,
            partialStdout: res.stdout,
            stderr: res.stderr,
          });
        }
        const summaryText = res.stdout.trim();
        return {
          summaryText,
          structuredOutput: req.outputSchema ? extractJsonFromCliOutput(summaryText) : undefined,
          durationMs: Date.now() - started,
        };
      }

      if (req.cli === "glm" || req.cli === "kimi") {
        const isGlm = req.cli === "glm";
        const profEnv = buildProfileAwareEnv(req.cli, req.accountProfile);
        const subKey = isGlm
          ? (profEnv.GLM_CODING_PLAN_KEY ?? profEnv.ZAI_CODING_PLAN_KEY ?? "").trim()
          : (profEnv.KIMI_CODING_PLAN_KEY ?? "").trim();
        if (!subKey) {
          throw new CliExecutionError({
            message: isGlm
              ? "GLM_CODING_PLAN_KEY missing for Z.ai GLM Coding Plan"
              : "KIMI_CODING_PLAN_KEY missing for Moonshot Kimi Code",
            cli: req.cli,
            accountProfile: req.accountProfile,
            exitCode: 1,
          });
        }
        const launch = resolveProviderWorkspaceLaunch(req, { scratchDir, schemaPath, outPath });
        registerLaunchSandboxBinds(launch);
        const res = await runCommandWithStdin(launch.command, launch.args, {
          cwd: req.workspaceDir,
          stdinText: launch.stdinText,
          timeoutMs,
          env: applyStorageBridgeEnv(launch.env),
        });
        if (res.exitCode !== 0) {
          throw new CliExecutionError({
            message: `${req.cli} workspace run failed (exit ${res.exitCode}): ${summarizeCliFailureDetail(res.stderr, res.stdout)}`,
            cli: req.cli,
            accountProfile: req.accountProfile,
            exitCode: res.exitCode,
            partialStdout: res.stdout,
            stderr: res.stderr,
          });
        }
        const summaryText = res.stdout.trim();
        return {
          summaryText,
          structuredOutput: req.outputSchema ? extractJsonFromCliOutput(summaryText) : undefined,
          durationMs: Date.now() - started,
        };
      }

      if (req.cli === "ergo") {
        const structured = await this.executeStructured({
          cli: "ergo",
          accountProfile: req.accountProfile,
          model: req.model,
          prompt: `${loadLocalWorkspaceDocs(req.workspaceDir)}\n\n${req.prompt}`.trim(),
          schema: req.outputSchema ?? {
            type: "object",
            properties: { summary: { type: "string" } },
            required: ["summary"],
          },
          workDir: req.workspaceDir,
          timeoutMs,
        });
        const summaryText =
          typeof structured === "object" && structured !== null && "summary" in structured
            ? String((structured as Record<string, unknown>).summary ?? "")
            : JSON.stringify(structured);
        return {
          summaryText,
          structuredOutput: req.outputSchema ? structured : undefined,
          durationMs: Date.now() - started,
        };
      }

      if (
        req.cli === "copilot" ||
        req.cli === "kiro" ||
        req.cli === "droid" ||
        req.cli === "hermes" ||
        req.cli === "pi" ||
        req.cli === "prime" ||
        req.cli === "qwen"
      ) {
        const launch = resolveProviderWorkspaceLaunch(req, { scratchDir, schemaPath, outPath });
        registerLaunchSandboxBinds(launch);
        const res = await runCommandWithStdin(launch.command, launch.args, {
          cwd: req.workspaceDir,
          timeoutMs,
          env: applyStorageBridgeEnv(launch.env),
        });
        if (res.exitCode !== 0) {
          throw new CliExecutionError({
            message: `${launch.command} workspace run failed (exit ${res.exitCode}): ${summarizeCliFailureDetail(res.stderr, res.stdout)}`,
            cli: req.cli,
            accountProfile: req.accountProfile,
            exitCode: res.exitCode,
            partialStdout: res.stdout,
            stderr: res.stderr,
          });
        }
        const summaryText = res.stdout.trim();
        return {
          summaryText,
          structuredOutput: req.outputSchema ? extractJsonFromCliOutput(summaryText) : undefined,
          durationMs: Date.now() - started,
        };
      }

      if (req.cli === "opencode") {
        const launch = resolveProviderWorkspaceLaunch(req, { scratchDir, schemaPath, outPath });
        registerLaunchSandboxBinds(launch);
        const res = await runCommandWithStdin(launch.command, launch.args, {
          cwd: req.workspaceDir,
          timeoutMs,
          env: applyStorageBridgeEnv(launch.env),
        });
        if (res.exitCode !== 0) {
          throw new CliExecutionError({
            message: `opencode workspace run failed (exit ${res.exitCode}): ${summarizeCliFailureDetail(res.stderr, res.stdout)}`,
            cli: "opencode",
            accountProfile: req.accountProfile,
            exitCode: res.exitCode,
            partialStdout: res.stdout,
            stderr: res.stderr,
          });
        }
        const summaryText = res.stdout.trim();
        return {
          summaryText,
          structuredOutput: req.outputSchema ? extractJsonFromCliOutput(summaryText) : undefined,
          durationMs: Date.now() - started,
        };
      }

      // agy
      const launch = resolveProviderWorkspaceLaunch(req, { scratchDir, schemaPath, outPath });
      registerLaunchSandboxBinds(launch);
      const res = await runCommandWithStdin(launch.command, launch.args, {
        cwd: req.workspaceDir,
        timeoutMs,
        env: applyStorageBridgeEnv(launch.env),
      });
      if (res.exitCode !== 0) {
        throw new CliExecutionError({
          message: `agy workspace run failed (exit ${res.exitCode}): ${summarizeCliFailureDetail(res.stderr, res.stdout)}`,
          cli: "agy",
          accountProfile: req.accountProfile,
          exitCode: res.exitCode,
          partialStdout: res.stdout,
          stderr: res.stderr,
        });
      }
      const structuredOutput = req.outputSchema ? extractJsonFromCliOutput(res.stdout) : undefined;
      return {
        summaryText: res.stdout.trim(),
        structuredOutput,
        durationMs: Date.now() - started,
      };
    } finally {
      if (activeStorageBridge) {
        await activeStorageBridge.close();
      }
      if (fs.existsSync(schemaPath)) fs.unlinkSync(schemaPath);
      if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
    }
  }
}

/**
 * Deterministic offline Mock CLI executor so developers can test the full pipeline,
 * SQLite caching, storage sync, and web UI locally with `AGENT_CLI=mock` in <1s.
 */
export class MockSubscriptionCliExecutor implements SubscriptionCliExecutor {
  async checkAuthStatus(cli: CliProvider): Promise<AuthCheckResult> {
    return {
      cli,
      authenticated: true,
      detail: "Mock executor ready",
      loginHint: "",
    };
  }

  async executeStructured(req: StructuredExecutionRequest): Promise<unknown> {
    return sandboxExecutionStore.run(
      { cli: req.cli, sandboxMode: "read-only" },
      () => this.executeStructuredInner(req),
    );
  }

  private async executeStructuredInner(req: StructuredExecutionRequest): Promise<unknown> {
    const itemMatches = [
      ...req.prompt.matchAll(/--- ITEM (\S+) ---\n([\s\S]*?)(?=\n--- ITEM |\n*$)/g),
    ];
    if (itemMatches.length > 0 && req.schema.properties?.evaluations) {
      const evaluations = itemMatches.map((m) => {
        const id = m[1] ?? "unknown";
        const body = m[2] ?? "";
        const isUrgent = /urgent|outage|incident|breach|p1|fail/i.test(body);
        const isHigh = /high|regression|blocked|stale/i.test(body);
        const priority = isUrgent ? "critical" : isHigh ? "high" : "medium";
        const citeMatches = [...body.matchAll(/\[(ev-[A-Za-z0-9_-]+)\]/g)].map((cm) => cm[1]!);
        return {
          id,
          priority,
          action_required: isUrgent || isHigh,
          owner: "on-call",
          next_step:
            isUrgent || isHigh
              ? "Verify root cause and post remediation update."
              : "Monitor on next scheduled check.",
          summary: `Automated triage completed for ${id} (${priority} priority).`,
          citations: citeMatches.slice(0, 2),
        };
      });
      return { evaluations };
    }

    // Deterministic mock support for Multi-Agent Orchestrator Plan schema
    if (itemMatches.length > 0 && req.schema.properties?.executive_plan && req.schema.properties?.tasks) {
      const tasks = itemMatches.map((m) => {
        const item_id = m[1] ?? "unknown";
        const body = m[2] ?? "";
        const isUrgent = /urgent|outage|incident|breach|p1|fail/i.test(body);
        const isHigh = /high|regression|blocked|stale/i.test(body);
        const priority = isUrgent ? "critical" : isHigh ? "high" : "medium";
        const action_required = isUrgent || isHigh;
        return {
          item_id,
          assigned_role: action_required ? "implementer" : "researcher",
          priority,
          action_required,
          owner: action_required ? "on-call" : "core-eng",
          objective: action_required
            ? `Draft concrete remediation steps for ${item_id}.`
            : `Summarize status and evidence for ${item_id}.`,
          acceptance_criteria: "Cite valid [ev-...] packet IDs and define a concrete next step.",
        };
      });
      return {
        executive_plan: `Orchestrated ${tasks.length} signal(s) across specialist roles.`,
        tasks,
      };
    }

    // Deterministic mock support for Multi-Agent QA Reviewer schema
    if (req.schema.properties?.approved && req.schema.properties?.verdict_summary) {
      return {
        approved: true,
        verdict_summary: "Verified against Orchestrator acceptance criteria and packet citations.",
        required_fixes: [],
      };
    }

    // Deterministic mock support for Memory Compaction schema
    if (req.schema.properties?.compacted_summary) {
      const entryLines = [...req.prompt.matchAll(/^- \[([^\]]+)\]\s*(.+)$/gm)].map(
        (m) => `${m[1]}: ${m[2]}`,
      );
      return {
        compacted_summary:
          entryLines.length > 0
            ? `Compacted ${entryLines.length} run(s): ${entryLines.slice(0, 3).join(" | ")}`
            : "Compacted historical operational baseline.",
        durable_facts: entryLines.slice(0, 3),
      };
    }

    // Deterministic mock support for Self-Improvement Rule Proposal schema
    if (req.schema.properties?.proposed_rules) {
      const overrideMatches = [
        ...req.prompt.matchAll(/^- Item (\S+) \(([^)]*)\) by [^:]+: "([^"]+)"$/gm),
      ];
      const proposed_rules = overrideMatches.slice(0, 2).map((m) => ({
        rule_text: `When triaging items similar to ${m[1]} (${m[3]}), apply ${m[2] || "operator guidance"}.`,
        rationale: `Learned from operator override on ${m[1]}: "${m[3]}"`,
      }));
      return { proposed_rules };
    }

    // Deterministic mock support for Optional Human-in-the-Loop Action Queue schema
    if (req.schema.properties?.proposed_actions) {
      const itemLines = [
        ...req.prompt.matchAll(/^- \[([A-Z]+)\] (\S+) \((.+?)\) (?:\u2014|-) nextStep=(.+)$/gm),
      ];
      const proposed_actions = itemLines.slice(0, 3).map((m) => ({
        item_id: m[2] ?? "item-1",
        kind: "webhook_post",
        title: `Execute follow-up for ${m[2] ?? "item"}`,
        rationale: `${m[1] ?? "HIGH"} priority item requires action: ${m[4] ?? "follow up"}`,
        target: "",
        payload: {
          itemId: m[2] ?? "item-1",
          headline: m[3] ?? "",
          recommendedAction: m[4] ?? "",
        },
      }));
      return { proposed_actions };
    }

    return {};
  }

  async executeWorkspaceAgent(req: WorkspaceExecutionRequest): Promise<WorkspaceExecutionResult> {
    return sandboxExecutionStore.run(
      { cli: req.cli, sandboxMode: req.sandbox },
      () => this.executeWorkspaceAgentInner(req),
    );
  }

  private async executeWorkspaceAgentInner(
    req: WorkspaceExecutionRequest,
  ): Promise<WorkspaceExecutionResult> {
    if (req.outputSchema?.properties?.deliverable_markdown) {
      const citeMatches = [...req.prompt.matchAll(/\[(ev-[A-Za-z0-9_-]+)\]/g)].map((cm) => cm[1]!);
      const uniqueCites = [...new Set(citeMatches)].slice(0, 2);
      const deliverable = {
        deliverable_markdown: `### Action Plan\n- Verified evidence ${uniqueCites.join(", ") || "(none)"}\n- Prepared remediation & stakeholder update.`,
        next_step: "Execute specialist remediation plan and confirm recovery.",
        summary: "Specialist completed investigation and prepared action plan.",
        citations: uniqueCites,
      };
      return {
        summaryText: deliverable.deliverable_markdown,
        structuredOutput: deliverable,
        durationMs: 5,
      };
    }

    const note =
      "Mock workspace agent inspected `agent/workspace/` instructions and verified operational readiness.";
    return {
      summaryText: note,
      structuredOutput: req.outputSchema ? { headline: note, highlights: [note] } : undefined,
      durationMs: 5,
    };
  }
}
