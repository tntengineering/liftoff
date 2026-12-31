import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseEnvFileContent } from "../config.ts";
import { AgentDatabase } from "../storage/db.ts";
import {
  type CloudDeployTarget,
  evaluateFreeTierFailsafe,
  formatFreeTierFailsafeMessage,
  type FreeTierFailsafeEvaluation,
} from "./free-tier-guard.ts";
import {
  inspectTargetReadiness,
  MissingPrerequisiteGuidedError,
  type SetupTargetId,
} from "./auto-setup.ts";
import { assertDedicatedGcpTarget, configuredGcpProject, connectCloudSubscriptionCrossPlatform } from "./cloud-ops.ts";
import { registerAgentDirectory } from "./fleet.ts";
import { resolveOpenModelSpec, upsertAgentOpenModelConfig } from "./open-models.ts";
import { scaffoldAgentProject } from "./scaffolder.ts";
import { parseHumanSchedule } from "./schedule.ts";
import {
  formatHarnessModelForOpenBrain,
  isSelfHostedOpenModelInput,
  normalizeOpenModelPullInput,
  parseVmToolpacks,
  type VmToolpackId,
} from "./vm-capabilities.ts";
import {
  buildVmHandoffSummary,
  persistVmHandoffArtifacts,
  type VmHandoffSummary,
} from "./vm-handoff.ts";
import {
  execCrossPlatformSync,
  resolveCrossPlatformBash,
} from "./windows-compat.ts";

export class BillingFailsafeBlockedError extends Error {
  public readonly evaluation: FreeTierFailsafeEvaluation;
  constructor(evaluation: FreeTierFailsafeEvaluation) {
    super(formatFreeTierFailsafeMessage(evaluation));
    this.name = "BillingFailsafeBlockedError";
    this.evaluation = evaluation;
  }
}

const CLOUD_ALIASES: Record<string, CloudDeployTarget> = {
  gcp: "gcp",
  google: "gcp",
  "google-cloud": "gcp",
  cloudflare: "cloudflare",
  cf: "cloudflare",
  aws: "aws",
  lightsail: "aws",
  azure: "azure",
  az: "azure",
  digitalocean: "digitalocean",
  do: "digitalocean",
  linode: "linode",
  akamai: "linode",
  fly: "fly",
  "fly.io": "fly",
  flyio: "fly",
  hetzner: "hetzner",
  ssh: "ssh",
  vps: "ssh",
  docker: "docker",
  compose: "docker",
};

export function normalizeCloudDeployTarget(raw?: string): CloudDeployTarget {
  const clean = (raw ?? "gcp").trim().toLowerCase();
  const mapped = CLOUD_ALIASES[clean];
  if (!Object.hasOwn(CLOUD_ALIASES, clean) || !mapped) {
    throw new Error(
      `Unknown cloud target "${raw}". Supported (-c / --cloud): gcp, cloudflare, aws, azure, digitalocean, linode, fly, hetzner, ssh, docker.`,
    );
  }
  return mapped;
}

function upsertEnvKeys(configPath: string, updates: Record<string, string>): void {
  let text = fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf8") : "";
  for (const [k, v] of Object.entries(updates)) {
    const line = `${k}="${v}"`;
    const activeLineRe = new RegExp(`^\\s*${k}=`);
    if (new RegExp(`^\\s*${k}=.*$`, "m").test(text)) {
      let seen = false;
      text = text
        .split("\n")
        .filter((rawLine) => {
          if (activeLineRe.test(rawLine)) {
            if (!seen) {
              seen = true;
              return true;
            }
            return false;
          }
          return true;
        })
        .map((rawLine) => (activeLineRe.test(rawLine) ? line : rawLine))
        .join("\n");
    } else {
      const commentedRe = new RegExp(`^#\\s*${k}=.*$`, "m");
      text = commentedRe.test(text)
        ? text.replace(commentedRe, () => line)
        : `${text.trimEnd()}\n${line}\n`;
    }
  }
  fs.writeFileSync(configPath, text, "utf8");
}

function recordDeploySecurityEvent(
  repoDir: string,
  eventType: string,
  summary: string,
  metadata: Record<string, unknown>,
): void {
  const dbPath = path.join(repoDir, ".agent-data", "agent.db");
  try {
    const db = new AgentDatabase(dbPath);
    try {
      db.appendSecurityAuditEvent({
        eventType,
        actor: process.env.USER ?? "liftoff-cli",
        summary,
        metadata,
      });
    } finally {
      db.close();
    }
  } catch {
    // Audit logging should not block read-only or uninitialized directories
  }
}

export interface ConfigureStandaloneAgentOptions {
  repoDir: string;
  agentOrModel?: string;
  cli?: string;
  harness?: string;
  model?: string;
  toolpacks?: string | readonly string[];
  project?: string;
  schedule?: string;
  alwaysOn?: boolean;
  noSchedule?: boolean;
  noSources?: boolean;
  noAlerts?: boolean;
  alerts?: string;
  ui?: boolean;
  noUi?: boolean;
  strictFree?: boolean;
  settingsFile?: string;
  approvalMode?: string;
  allowedTools?: string;
  extraArgs?: string;
  addDirs?: string;
  timeout?: string;
  writeDirs?: string;
  workspaceChown?: boolean;
  storageAccess?: string;
  storagePrefixes?: string;
  dryRun?: boolean;
}

export interface ConfigureStandaloneAgentResult {
  configPath: string;
  connectorsPath: string;
  cli: string;
  model: string;
  openModelId?: string;
  recommendedHostRamMb?: number;
  toolpacks: VmToolpackId[];
  project?: string;
  schedule: string;
  onCalendar: string;
  noSources: boolean;
  alertChannel: string;
  watchdogEnabled: boolean;
  uiEnabled: boolean;
  strictFree: boolean;
  dryRun: boolean;
}

const KNOWN_CLI_PROVIDERS = new Set([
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
]);

const CLI_ALIASES: Readonly<Record<string, string>> = {
  chatgpt: "codex",
  openai: "codex",
  antigravity: "agy",
  zai: "glm",
  "z.ai": "glm",
  "glm-cli": "glm",
  moonshot: "kimi",
};

const DIRECT_OPEN_MODEL_SHORTCUTS: Readonly<Record<string, string>> = {
  "glm-vm": "glm4:9b",
  glm4: "glm4:9b",
  "glm-4": "glm4:9b",
  "glm4-9b": "glm4:9b",
  "glm-4-9b": "glm4:9b",
  "deepseek-r1": "deepseek-r1:7b",
  "qwen-coder": "qwen2.5-coder:7b",
  "qwen2.5-coder": "qwen2.5-coder:7b",
  hermes3: "hermes3:8b",
  "hermes-3": "hermes3:8b",
  gemma3: "gemma3:4b",
  "llama3.2": "llama3.2:3b",
  mistral: "mistral:7b",
  phi4: "phi4:14b",
  "phi-4": "phi4:14b",
  codestral: "codestral:22b",
  devstral: "devstral:24b",
};

function resolveAgentCliAndModel(opts: {
  agentOrModel?: string;
  cli?: string;
  model?: string;
  existingCli?: string;
  existingModel?: string;
}): { cli: string; model: string; openModelId?: string; recommendedHostRamMb?: number } {
  const primaryRaw = (opts.cli ?? opts.agentOrModel ?? "").trim().toLowerCase();
  const explicitModelRaw = (opts.model ?? "").trim();

  if (primaryRaw) {
    const shortcutTag = DIRECT_OPEN_MODEL_SHORTCUTS[primaryRaw];
    if (
      shortcutTag ||
      primaryRaw.startsWith("ollama:") ||
      primaryRaw.includes(":") ||
      primaryRaw.includes("/")
    ) {
      const rawOpenInput = shortcutTag ?? (opts.cli ?? opts.agentOrModel ?? "").trim();
      const spec = resolveOpenModelSpec(rawOpenInput);
      return {
        cli: "ollama",
        model: spec.id,
        openModelId: spec.id,
        recommendedHostRamMb: spec.recommendedHostRamMb,
      };
    }
    const mappedCli = CLI_ALIASES[primaryRaw] ?? primaryRaw;
    if (mappedCli === "ollama") {
      const spec = resolveOpenModelSpec(explicitModelRaw || opts.existingModel || "qwen3:0.6b");
      return {
        cli: "ollama",
        model: spec.id,
        openModelId: spec.id,
        recommendedHostRamMb: spec.recommendedHostRamMb,
      };
    }
    if (KNOWN_CLI_PROVIDERS.has(mappedCli)) {
      if (explicitModelRaw && isSelfHostedOpenModelInput(explicitModelRaw, mappedCli)) {
        const spec = resolveOpenModelSpec(normalizeOpenModelPullInput(explicitModelRaw));
        return {
          cli: mappedCli,
          model: formatHarnessModelForOpenBrain(mappedCli, spec.id),
          openModelId: spec.id,
          recommendedHostRamMb: spec.recommendedHostRamMb,
        };
      }
      return {
        cli: mappedCli,
        model: explicitModelRaw,
      };
    }
    throw new Error(
      `Unknown AI CLI or open-weight model "${opts.cli ?? opts.agentOrModel}". Use a provider (claude, codex, gemini, glm, kimi, grok, muse, copilot, hermes, ollama) or an open-weight tag (glm4:9b, qwen2.5-coder:7b, deepseek-r1:7b, hermes3:8b, gemma3:4b, qwen3:0.6b).`,
    );
  }

  if (explicitModelRaw) {
    const spec = resolveOpenModelSpec(explicitModelRaw);
    return {
      cli: "ollama",
      model: spec.id,
      openModelId: spec.id,
      recommendedHostRamMb: spec.recommendedHostRamMb,
    };
  }

  const fallbackCli = (opts.existingCli ?? "claude").trim().toLowerCase() || "claude";
  const fallbackModel = (opts.existingModel ?? "").trim();
  if (fallbackCli === "ollama") {
    const spec = resolveOpenModelSpec(fallbackModel || "qwen3:0.6b");
    return {
      cli: "ollama",
      model: spec.id,
      openModelId: spec.id,
      recommendedHostRamMb: spec.recommendedHostRamMb,
    };
  }
  return { cli: fallbackCli, model: fallbackModel };
}

export function selectRecommendedMachineForRam(
  cloud: CloudDeployTarget,
  requiredRamMb: number,
): string | undefined {
  if (requiredRamMb <= 1024) return undefined;
  switch (cloud) {
    case "gcp":
      return requiredRamMb >= 32768
        ? "e2-standard-8"
        : requiredRamMb >= 16384
          ? "e2-standard-4"
          : requiredRamMb >= 8192
            ? "e2-standard-2"
            : requiredRamMb >= 4096
              ? "e2-medium"
              : "e2-small";
    case "aws":
      return requiredRamMb >= 32768
        ? "2xlarge_3_0"
        : requiredRamMb >= 16384
          ? "xlarge_3_0"
          : requiredRamMb >= 8192
            ? "large_3_0"
            : requiredRamMb >= 4096
              ? "medium_3_0"
              : "small_3_0";
    case "azure":
      return requiredRamMb >= 32768
        ? "Standard_B8ms"
        : requiredRamMb >= 16384
          ? "Standard_B4ms"
          : requiredRamMb >= 8192
            ? "Standard_B2ms"
            : requiredRamMb >= 4096
              ? "Standard_B2s"
              : "Standard_B1ms";
    case "hetzner":
      return requiredRamMb >= 32768
        ? "cx52"
        : requiredRamMb >= 16384
          ? "cx42"
          : requiredRamMb >= 8192
            ? "cx32"
            : "cx22";
    case "digitalocean":
      return requiredRamMb >= 32768
        ? "s-8vcpu-32gb"
        : requiredRamMb >= 16384
          ? "s-8vcpu-16gb"
          : requiredRamMb >= 8192
            ? "s-4vcpu-8gb"
            : requiredRamMb >= 4096
              ? "s-2vcpu-4gb"
              : "s-1vcpu-2gb";
    case "linode":
      return requiredRamMb >= 32768
        ? "g6-standard-8"
        : requiredRamMb >= 16384
          ? "g6-standard-6"
          : requiredRamMb >= 8192
            ? "g6-standard-4"
            : requiredRamMb >= 4096
              ? "g6-standard-2"
              : "g6-standard-1";
    default:
      return undefined;
  }
}

export function resolveSafeAgentWorkspaceDir(
  rawDir: string,
  fallbackSlug?: string,
): { repoDir: string; redirectedFromHome: boolean } {
  const resolvedDir = path.resolve(rawDir);
  if (
    fs.existsSync(path.join(resolvedDir, "agent.config.env")) ||
    fs.existsSync(path.join(resolvedDir, "agent.config.env.example"))
  ) {
    return { repoDir: resolvedDir, redirectedFromHome: false };
  }

  const homeDir = path.resolve(os.homedir());
  const isFsRoot =
    path.parse(resolvedDir).root === resolvedDir ||
    /^[A-Za-z]:[\\/]?$/.test(rawDir.trim());

  if (resolvedDir === homeDir || isFsRoot) {
    const cleanSlug =
      (fallbackSlug ?? "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40) || "my-cloud-agent";
    return {
      repoDir: path.join(homeDir, "CloudAgents", cleanSlug),
      redirectedFromHome: true,
    };
  }

  return { repoDir: resolvedDir, redirectedFromHome: false };
}

export function configureStandaloneAgentSettings(
  opts: ConfigureStandaloneAgentOptions,
): ConfigureStandaloneAgentResult {
  const safeWs = resolveSafeAgentWorkspaceDir(
    opts.repoDir,
    opts.harness ?? opts.cli ?? opts.agentOrModel,
  );
  const repoDir = safeWs.repoDir;
  if (safeWs.redirectedFromHome && !opts.dryRun) {
    fs.mkdirSync(repoDir, { recursive: true });
    if (!fs.existsSync(path.join(repoDir, "deploy", "provision-gcp.sh"))) {
      scaffoldAgentProject(repoDir, { initEnvFiles: true, overwriteExisting: false });
    }
  }

  const cfgPath = path.join(repoDir, "agent.config.env");
  const templatePath = path.join(repoDir, "agent.config.env.example");
  const connectorsPath = path.join(repoDir, "agent", "connectors.json");

  const existing = fs.existsSync(cfgPath)
    ? parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"))
    : fs.existsSync(templatePath)
      ? parseEnvFileContent(fs.readFileSync(templatePath, "utf8"))
      : {};

  const resolvedAgent = resolveAgentCliAndModel({
    agentOrModel: opts.agentOrModel,
    cli: opts.harness ?? opts.cli,
    model: opts.model,
    existingCli: existing.AGENT_CLI,
    existingModel: existing.AGENT_MODEL,
  });

  const parsedToolpacks: VmToolpackId[] =
    opts.toolpacks !== undefined
      ? parseVmToolpacks(opts.toolpacks)
      : parseVmToolpacks(existing.AGENT_VM_TOOLPACKS);

  const wantsAlwaysOn = Boolean(opts.alwaysOn) || Boolean(opts.noSchedule);
  const rawSched = wantsAlwaysOn
    ? "always-on"
    : (opts.schedule ?? existing.AGENT_SCHEDULE ?? "weekdays at 8:00am").trim();
  const parsedSched = parseHumanSchedule(rawSched, existing.AGENT_TIMEZONE || "America/New_York");

  const rawAlerts = opts.noAlerts
    ? "none"
    : (opts.alerts ?? existing.AGENT_ALERT_CHANNEL ?? "").trim();
  const alertChannel = rawAlerts ? rawAlerts.toLowerCase() : "default";
  const isQuietNoAlerts = Boolean(opts.noAlerts || alertChannel === "none");
  const watchdogEnabled = isQuietNoAlerts
    ? false
    : (existing.WATCHDOG_ENABLED ?? "true").trim().toLowerCase() !== "false";
  const headlessStandaloneDefault = Boolean(opts.noSources && isQuietNoAlerts);
  const uiEnabled =
    opts.ui === true
      ? true
      : opts.noUi === true || headlessStandaloneDefault
        ? false
        : (existing.UI_ENABLED ?? "true").trim().toLowerCase() !== "false";
  const cleanProject = configuredGcpProject(opts.project) || undefined;
  const strictFree = Boolean(opts.strictFree);

  if (!opts.dryRun) {
    if (!fs.existsSync(cfgPath) && fs.existsSync(templatePath)) {
      fs.copyFileSync(templatePath, cfgPath);
    }
    const envUpdates: Record<string, string> = {
      AGENT_CLI: resolvedAgent.cli,
      AGENT_MODEL: resolvedAgent.model,
      AGENT_OPEN_MODEL: resolvedAgent.openModelId ?? "",
    };
    if (resolvedAgent.cli === "ollama" || resolvedAgent.openModelId) {
      envUpdates.OLLAMA_HOST = existing.OLLAMA_HOST || "http://127.0.0.1:11434";
    }
    if (opts.toolpacks !== undefined) {
      envUpdates.AGENT_VM_TOOLPACKS = parsedToolpacks.join(",");
      if (parsedToolpacks.includes("browser")) {
        envUpdates.COMPUTER_USE_ENABLED = "true";
      }
    }
    if (cleanProject) {
      envUpdates.GCP_PROJECT_ID = cleanProject;
    }
    if (opts.schedule !== undefined || wantsAlwaysOn) {
      envUpdates.AGENT_SCHEDULE = rawSched;
      envUpdates.AGENT_SCHEDULE_ONCALENDAR = parsedSched.onCalendar;
      if (parsedSched.onCalendar === "disabled") {
        envUpdates.AGENT_ENABLE_QUEUE_POLLER = "false";
      }
    }
    if (opts.noAlerts || opts.alerts !== undefined) {
      envUpdates.AGENT_ALERT_CHANNEL = alertChannel;
      if (isQuietNoAlerts) {
        envUpdates.WATCHDOG_ENABLED = "false";
      }
    }
    if (opts.ui !== undefined || opts.noUi !== undefined || headlessStandaloneDefault) {
      envUpdates.UI_ENABLED = uiEnabled ? "true" : "false";
    }
    if (strictFree) {
      envUpdates.AGENT_BILLING_FAILSAFE = "strict-free";
    }
    if (opts.settingsFile !== undefined) {
      envUpdates.AGENT_CLI_SETTINGS_FILE = opts.settingsFile.trim();
    }
    if (opts.approvalMode !== undefined) {
      envUpdates.AGENT_APPROVAL_MODE = opts.approvalMode.trim();
    }
    if (opts.allowedTools !== undefined) {
      envUpdates.AGENT_ALLOWED_TOOLS = opts.allowedTools.trim();
    }
    if (opts.extraArgs !== undefined) {
      envUpdates.AGENT_CLI_EXTRA_ARGS = opts.extraArgs.trim();
    }
    if (opts.addDirs !== undefined) {
      envUpdates.AGENT_CLI_ADD_DIRS = opts.addDirs.trim();
    }
    if (opts.timeout !== undefined) {
      envUpdates.AGENT_WORKSPACE_TIMEOUT_MS = opts.timeout.trim();
    }
    if (opts.writeDirs !== undefined) {
      envUpdates.AGENT_SANDBOX_WRITE_DIRS = opts.writeDirs.trim();
    }
    if (opts.workspaceChown !== undefined) {
      envUpdates.AGENT_WORKSPACE_CHOWN = opts.workspaceChown ? "true" : "false";
    }
    if (opts.storageAccess !== undefined) {
      envUpdates.AGENT_WORKSPACE_STORAGE_ACCESS = opts.storageAccess.trim();
    }
    if (opts.storagePrefixes !== undefined) {
      envUpdates.AGENT_WORKSPACE_STORAGE_PREFIXES = opts.storagePrefixes.trim();
    }
    if (opts.noSources) envUpdates.AGENT_SIGNALS_FILE = "";
    upsertEnvKeys(cfgPath, envUpdates);

    if (opts.noSources || opts.noAlerts || alertChannel === "none") {
      fs.mkdirSync(path.dirname(connectorsPath), { recursive: true });
      let doc: {
        useSampleSignalsWhenEmpty?: boolean;
        sources?: unknown[];
        notifications?: unknown[];
        mcpServers?: unknown[];
        [k: string]: unknown;
      } = {
        useSampleSignalsWhenEmpty: false,
        sources: [],
        notifications: [],
        mcpServers: [],
      };
      if (fs.existsSync(connectorsPath)) {
        try {
          doc = JSON.parse(fs.readFileSync(connectorsPath, "utf8")) as typeof doc;
        } catch {
          // Reset malformed connectors file cleanly
        }
      }
      if (opts.noSources) {
        doc.useSampleSignalsWhenEmpty = false;
        doc.sources = [];
      }
      if (opts.noAlerts || alertChannel === "none") {
        doc.notifications = [];
      }
      fs.writeFileSync(connectorsPath, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
    }
  }

  return {
    configPath: cfgPath,
    connectorsPath,
    cli: resolvedAgent.cli,
    model: resolvedAgent.model,
    openModelId: resolvedAgent.openModelId,
    recommendedHostRamMb: resolvedAgent.recommendedHostRamMb,
    toolpacks: parsedToolpacks,
    ...(cleanProject ? { project: cleanProject } : {}),
    schedule: rawSched,
    onCalendar: parsedSched.onCalendar,
    noSources: Boolean(opts.noSources),
    alertChannel,
    watchdogEnabled,
    uiEnabled,
    strictFree,
    dryRun: Boolean(opts.dryRun),
  };
}

export function detectActiveGcloudProject(): string | undefined {
  try {
    const out = execCrossPlatformSync("gcloud", ["config", "get-value", "project"], {
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3_500,
    }).trim();
    if (!out || out === "(unset)" || out === "your-gcp-project-id") return undefined;
    return /^[a-z][a-z0-9-]{4,29}$/.test(out) ? out : undefined;
  } catch {
    return undefined;
  }
}

export interface UnifiedDeployOptions {
  repoDir: string;
  cloudRaw?: string;
  cli?: string;
  harness?: string;
  model?: string;
  toolpacks?: string | readonly string[];
  project?: string;
  machine?: string;
  region?: string;
  schedule?: string;
  alwaysOn?: boolean;
  noSchedule?: boolean;
  noSources?: boolean;
  noAlerts?: boolean;
  alerts?: string;
  sshTarget?: string;
  ui?: boolean;
  noUi?: boolean;
  storageOnly?: boolean;
  allowPaid?: boolean;
  strictFree?: boolean;
  settingsFile?: string;
  approvalMode?: string;
  allowedTools?: string;
  extraArgs?: string;
  timeout?: string;
  writeDirs?: string;
  connectSubscription?: boolean;
  oauthToken?: string;
  dryRun?: boolean;
}

export interface UnifiedDeployResult {
  status: "provisioner_completed" | "dry_run";
  deploymentVerified: false;
  cloud: CloudDeployTarget;
  command: string;
  cliConfigured?: string;
  openModelRequested?: string;
  toolpacksConfigured?: VmToolpackId[];
  projectConfigured?: string;
  detectedGcpProject?: string;
  scheduleConfigured?: string;
  noSources?: boolean;
  noAlerts?: boolean;
  connectSubscriptionPlanned?: boolean;
  subscriptionAuth?: {
    connected: boolean;
    provider: string;
    target: string;
    secretName?: string;
    message: string;
  };
  failsafe: FreeTierFailsafeEvaluation;
  handoff: VmHandoffSummary;
  savedHandoffPaths?: { jsonPath: string; markdownPath: string };
}

export function buildUnderlyingProvisionCommand(
  cloud: CloudDeployTarget,
  opts: {
    machine?: string;
    region?: string;
    sshTarget?: string;
    noUi?: boolean;
    storageOnly?: boolean;
  },
): { cmd: string; args: string[]; display: string } {
  const extra: string[] = [];
  switch (cloud) {
    case "gcp": {
      if (opts.noUi) extra.push("--no-ui");
      return {
        cmd: "bash",
        args: ["./deploy/provision-gcp.sh", ...extra],
        display: `./deploy/provision-gcp.sh${extra.length ? ` ${extra.join(" ")}` : ""}`,
      };
    }
    case "cloudflare": {
      if (opts.storageOnly) extra.push("--storage-only");
      return {
        cmd: "bash",
        args: ["./deploy/provision-cloudflare.sh", ...extra],
        display: `./deploy/provision-cloudflare.sh${extra.length ? ` ${extra.join(" ")}` : ""}`,
      };
    }
    case "aws": {
      if (opts.region) extra.push("--region", opts.region);
      if (opts.machine) extra.push("--bundle", opts.machine);
      if (opts.noUi) extra.push("--no-ui");
      return {
        cmd: "bash",
        args: ["./deploy/provision-lightsail.sh", ...extra],
        display: `./deploy/provision-lightsail.sh${extra.length ? ` ${extra.join(" ")}` : ""}`,
      };
    }
    case "azure": {
      if (opts.region) extra.push("--location", opts.region);
      if (opts.machine) extra.push("--size", opts.machine);
      if (opts.noUi) extra.push("--no-ui");
      return {
        cmd: "bash",
        args: ["./deploy/provision-azure.sh", ...extra],
        display: `./deploy/provision-azure.sh${extra.length ? ` ${extra.join(" ")}` : ""}`,
      };
    }
    case "digitalocean": {
      if (opts.region) extra.push("--region", opts.region);
      if (opts.machine) extra.push("--size", opts.machine);
      if (opts.noUi) extra.push("--no-ui");
      return {
        cmd: "bash",
        args: ["./deploy/provision-digitalocean.sh", ...extra],
        display: `./deploy/provision-digitalocean.sh${extra.length ? ` ${extra.join(" ")}` : ""}`,
      };
    }
    case "linode": {
      if (opts.region) extra.push("--region", opts.region);
      if (opts.machine) extra.push("--type", opts.machine);
      if (opts.noUi) extra.push("--no-ui");
      return {
        cmd: "bash",
        args: ["./deploy/provision-linode.sh", ...extra],
        display: `./deploy/provision-linode.sh${extra.length ? ` ${extra.join(" ")}` : ""}`,
      };
    }
    case "hetzner": {
      if (opts.region) extra.push("--location", opts.region);
      if (opts.machine) extra.push("--type", opts.machine);
      if (opts.noUi) extra.push("--no-ui");
      return {
        cmd: "bash",
        args: ["./deploy/provision-hetzner.sh", ...extra],
        display: `./deploy/provision-hetzner.sh${extra.length ? ` ${extra.join(" ")}` : ""}`,
      };
    }
    case "fly": {
      if (opts.region) extra.push("--region", opts.region);
      return {
        cmd: "bash",
        args: ["./deploy/provision-fly.sh", ...extra],
        display: `./deploy/provision-fly.sh${extra.length ? ` ${extra.join(" ")}` : ""}`,
      };
    }
    case "ssh": {
      if (!opts.sshTarget) {
        throw new Error("liftoff deploy -c ssh requires --target <user@server-ip> (or DEPLOY_SSH_HOST in agent.config.env).");
      }
      extra.push(opts.sshTarget);
      if (opts.noUi) extra.push("--no-ui");
      return {
        cmd: "bash",
        args: ["./deploy/deploy-ssh-vm.sh", ...extra],
        display: `./deploy/deploy-ssh-vm.sh ${extra.join(" ")}`,
      };
    }
    case "docker": {
      return {
        cmd: "docker",
        args: ["compose", "up", "-d", "--build"],
        display: "docker compose up -d --build",
      };
    }
  }
}

export function runUnifiedCloudDeploy(opts: UnifiedDeployOptions): UnifiedDeployResult {
  const cloud = normalizeCloudDeployTarget(opts.cloudRaw);
  const effectiveCliArg = opts.harness ?? opts.cli;
  const safeWs = resolveSafeAgentWorkspaceDir(
    opts.repoDir,
    effectiveCliArg ?? opts.model,
  );
  const repoDir = safeWs.repoDir;
  if (safeWs.redirectedFromHome && !opts.dryRun) {
    fs.mkdirSync(repoDir, { recursive: true });
    if (!fs.existsSync(path.join(repoDir, "deploy", "provision-gcp.sh"))) {
      scaffoldAgentProject(repoDir, { initEnvFiles: true, overwriteExisting: false });
    }
  }

  const cfgPath = path.join(repoDir, "agent.config.env");
  const templatePath = path.join(repoDir, "agent.config.env.example");
  if (!fs.existsSync(cfgPath) && fs.existsSync(templatePath) && !opts.dryRun) {
    fs.copyFileSync(templatePath, cfgPath);
  }
  const existing = fs.existsSync(cfgPath)
    ? parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"))
    : {};

  if (cloud === "gcp") assertDedicatedGcpTarget(existing);
  const hasStandaloneOverrides = Boolean(
    effectiveCliArg ||
      opts.model ||
      opts.toolpacks !== undefined ||
      opts.project ||
      opts.schedule !== undefined ||
      opts.alwaysOn ||
      opts.noSchedule ||
      opts.noSources ||
      opts.noAlerts ||
      opts.alerts !== undefined ||
      opts.ui !== undefined ||
      opts.strictFree ||
      opts.settingsFile !== undefined ||
      opts.approvalMode !== undefined ||
      opts.allowedTools !== undefined ||
      opts.extraArgs !== undefined ||
      opts.timeout !== undefined ||
      opts.writeDirs !== undefined,
  );
  const standaloneSettings: ConfigureStandaloneAgentOptions = {
    repoDir,
    cli: effectiveCliArg,
    model: opts.model,
    toolpacks: opts.toolpacks,
    project: opts.project,
    schedule: opts.schedule,
    alwaysOn: opts.alwaysOn,
    noSchedule: opts.noSchedule,
    noSources: opts.noSources,
    noAlerts: opts.noAlerts,
    alerts: opts.alerts,
    ui: opts.ui,
    noUi: opts.noUi,
    strictFree: opts.strictFree,
    settingsFile: opts.settingsFile,
    approvalMode: opts.approvalMode,
    allowedTools: opts.allowedTools,
    extraArgs: opts.extraArgs,
    timeout: opts.timeout,
    writeDirs: opts.writeDirs,
  };
  const configuredAgent = hasStandaloneOverrides
    ? configureStandaloneAgentSettings({ ...standaloneSettings, dryRun: true })
    : undefined;

  const effectiveOpenModelSpec = configuredAgent?.openModelId
    ? resolveOpenModelSpec(configuredAgent.openModelId)
    : opts.model && isSelfHostedOpenModelInput(opts.model, effectiveCliArg ?? existing.AGENT_CLI)
      ? resolveOpenModelSpec(normalizeOpenModelPullInput(opts.model))
      : undefined;

  const effectiveMachine =
    opts.machine ??
    (effectiveOpenModelSpec
      ? selectRecommendedMachineForRam(cloud, effectiveOpenModelSpec.recommendedHostRamMb)
      : undefined);

  const freeDefaults: Record<string, string> = {};
  if (configuredAgent) {
    freeDefaults.AGENT_CLI = configuredAgent.cli;
    freeDefaults.AGENT_MODEL = configuredAgent.model;
    freeDefaults.AGENT_OPEN_MODEL = configuredAgent.openModelId ?? "";
    if (opts.toolpacks !== undefined) {
      freeDefaults.AGENT_VM_TOOLPACKS = configuredAgent.toolpacks.join(",");
    }
  }
  const requestedProject = configuredGcpProject(opts.project);
  if (cloud === "gcp") {
    if (requestedProject) {
      freeDefaults.GCP_PROJECT_ID = requestedProject;
    }
    if (!existing.GCP_REGION && !opts.region) freeDefaults.GCP_REGION = "us-east1";
    if (!existing.GCE_MACHINE_TYPE && !effectiveMachine) freeDefaults.GCE_MACHINE_TYPE = "e2-micro";
    if (!existing.GCE_DISK_SIZE_GB) freeDefaults.GCE_DISK_SIZE_GB = "20";
  } else if (cloud === "azure") {
    if (!existing.AZURE_VM_SIZE && !effectiveMachine) freeDefaults.AZURE_VM_SIZE = "Standard_B1s";
  } else if (cloud === "aws") {
    if (!existing.LIGHTSAIL_BUNDLE && !effectiveMachine) freeDefaults.LIGHTSAIL_BUNDLE = "micro_3_0";
  }

  const failsafe = evaluateFreeTierFailsafe({
    repoDir,
    cloud,
    requestedModel: effectiveOpenModelSpec?.id,
    requestedMachine: effectiveMachine,
    requestedRegion: opts.region,
    allowPaidFlag: opts.allowPaid,
    strictFreeFlag: opts.strictFree,
    storageOnly: opts.storageOnly,
    envOverrides: freeDefaults,
  });

  if (!failsafe.allowedToProceed) {
    if (!opts.dryRun) {
      recordDeploySecurityEvent(
        repoDir,
        "billing_failsafe_blocked",
        `Blocked unapproved paid deploy to ${cloud} ($${failsafe.estimatedMonthlyUsd.toFixed(2)}/mo)`,
        {
          cloud,
          estimatedMonthlyUsd: failsafe.estimatedMonthlyUsd,
          reasons: failsafe.reasons,
        },
      );
    }
    throw new BillingFailsafeBlockedError(failsafe);
  }

  const resolvedSshTarget = opts.sshTarget ?? existing.DEPLOY_SSH_HOST;
  const plan = buildUnderlyingProvisionCommand(cloud, {
    machine: effectiveMachine,
    region: opts.region,
    sshTarget: resolvedSshTarget,
    noUi: opts.noUi,
    storageOnly: opts.storageOnly,
  });

  const openModelId = effectiveOpenModelSpec?.id;
  const configuredProject = configuredGcpProject(opts.project ?? existing.GCP_PROJECT_ID);
  if (cloud === "gcp" && !configuredProject && !opts.dryRun) {
    const detected = detectActiveGcloudProject();
    const hint = detected
      ? `To use the active project, run liftoff deploy -c gcp --project ${detected}.`
      : "Pass your Google Cloud project ID with --project.";
    throw new Error(`Choose a Google Cloud project before deploying. ${hint}`);
  }

  const handoffDraft = buildVmHandoffSummary({
    repoDir,
    cloudOverride: cloud,
    projectIdOverride: configuredProject,
    tierSummaryOverride: failsafe.tierSummary,
    estimatedMonthlyUsdOverride: failsafe.estimatedMonthlyUsd,
    harnessOverride: configuredAgent?.cli,
    modelOverride: configuredAgent?.model,
    openModelOverride: openModelId,
    toolpacksOverride: configuredAgent?.toolpacks,
    skipLiveCloudLookup: Boolean(opts.dryRun),
  });

  const effectiveSubCli = configuredAgent?.cli ?? existing.AGENT_CLI ?? "claude";
  const shouldChainSubAuth = Boolean(opts.connectSubscription && !openModelId);
  const displayCommand = shouldChainSubAuth
    ? `${plan.display} && liftoff connect-subscription --cli ${effectiveSubCli}`
    : plan.display;

  if (opts.dryRun) {
    return {
      status: "dry_run",
      deploymentVerified: false,
      cloud,
      command: displayCommand,
      cliConfigured: configuredAgent?.cli,
      openModelRequested: openModelId,
      toolpacksConfigured: configuredAgent?.toolpacks,
      ...(requestedProject ? { projectConfigured: requestedProject } : {}),
      scheduleConfigured: configuredAgent?.schedule,
      noSources: configuredAgent?.noSources,
      noAlerts: Boolean(opts.noAlerts || opts.alerts?.trim().toLowerCase() === "none"),
      ...(shouldChainSubAuth ? { connectSubscriptionPlanned: true } : {}),
      failsafe,
      handoff: handoffDraft,
    };
  }

  if (cloud !== "ssh") {
    const readiness = inspectTargetReadiness(cloud as SetupTargetId, { repoDir });
    if (!readiness.installed || !readiness.authenticated) {
      throw new MissingPrerequisiteGuidedError(readiness);
    }
  }

  if (!fs.existsSync(path.join(repoDir, "deploy", "provision-gcp.sh"))) {
    scaffoldAgentProject(repoDir, {
      initEnvFiles: false,
      overwriteExisting: false,
      registerFleet: false,
    });
  }
  if (!fs.existsSync(cfgPath) && fs.existsSync(templatePath)) {
    fs.copyFileSync(templatePath, cfgPath);
  }

  if (hasStandaloneOverrides) {
    configureStandaloneAgentSettings(standaloneSettings);
  }
  if (Object.keys(freeDefaults).length > 0 && fs.existsSync(cfgPath)) {
    upsertEnvKeys(cfgPath, freeDefaults);
  }
  if (effectiveMachine && cloud === "gcp" && fs.existsSync(cfgPath)) {
    upsertEnvKeys(cfgPath, { GCE_MACHINE_TYPE: effectiveMachine });
  }
  if (opts.region && cloud === "gcp" && fs.existsSync(cfgPath)) {
    upsertEnvKeys(cfgPath, { GCP_REGION: opts.region, GCP_ZONE: `${opts.region}-b` });
  }
  if (openModelId) {
    upsertAgentOpenModelConfig(repoDir, openModelId, {
      preservePrimaryCli: Boolean(configuredAgent && configuredAgent.cli !== "ollama"),
    });
  }

  if (
    !process.env.NODE_TEST_CONTEXT ||
    Boolean(process.env.LIFTOFF_REGISTRY_PATH?.trim() || process.env.LIFTOFF_HOME_DIR?.trim())
  ) {
    try {
      registerAgentDirectory(repoDir);
    } catch {
      // Non-fatal if home directory is read-only
    }
  }

  if (failsafe.requiresPaidApproval) {
    recordDeploySecurityEvent(
      repoDir,
      "billing_failsafe_approved",
      `User approved paid cloud deploy to ${cloud} ($${failsafe.estimatedMonthlyUsd.toFixed(2)}/mo)`,
      { cloud, estimatedMonthlyUsd: failsafe.estimatedMonthlyUsd, openModel: openModelId ?? null },
    );
  }

  if (plan.cmd === "bash") {
    const bashRt = resolveCrossPlatformBash();
    if (!bashRt.available) {
      throw new Error(bashRt.installHint);
    }
    execFileSync(bashRt.bashBinary, plan.args, { cwd: repoDir, stdio: "inherit" });
  } else {
    execCrossPlatformSync(plan.cmd, plan.args, {
      cwd: repoDir,
      stdio: "inherit",
    });
  }

  const subscriptionAuth = shouldChainSubAuth
    ? connectCloudSubscriptionCrossPlatform({
        repoDir,
        cli: effectiveSubCli,
        oauthToken: opts.oauthToken,
      })
    : undefined;

  const finalHandoff = buildVmHandoffSummary({
    repoDir,
    cloudOverride: cloud,
    tierSummaryOverride: failsafe.tierSummary,
    estimatedMonthlyUsdOverride: failsafe.estimatedMonthlyUsd,
    harnessOverride: configuredAgent?.cli,
    modelOverride: configuredAgent?.model,
    openModelOverride: openModelId,
    toolpacksOverride: configuredAgent?.toolpacks,
  });
  const savedHandoffPaths = persistVmHandoffArtifacts(repoDir, finalHandoff);

  return {
    status: "provisioner_completed",
    deploymentVerified: false,
    cloud,
    command: displayCommand,
    cliConfigured: configuredAgent?.cli,
    openModelRequested: openModelId,
    toolpacksConfigured: configuredAgent?.toolpacks,
    scheduleConfigured: configuredAgent?.schedule,
    noSources: configuredAgent?.noSources,
    noAlerts: Boolean(opts.noAlerts || opts.alerts?.trim().toLowerCase() === "none"),
    ...(shouldChainSubAuth ? { connectSubscriptionPlanned: true } : {}),
    ...(subscriptionAuth ? { subscriptionAuth } : {}),
    failsafe,
    handoff: finalHandoff,
    savedHandoffPaths,
  };
}
