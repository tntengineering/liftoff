import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type AgentExecutionMode,
  type CliProvider,
  parseEnvFileContent,
} from "../config.ts";
import { slugifyAgentName } from "./cloud-ops.ts";
import {
  type AgentInfraCostReport,
  estimateFleetInfraCost,
  type FleetInfraCostReport,
} from "./cost.ts";
import { resolvePackageRoot, scaffoldAgentProject } from "./scaffolder.ts";
import { readRunStatus, type RunStatus } from "./run-status.ts";
import { parseHumanSchedule } from "./schedule.ts";

export interface RegisteredAgentEntry {
  slug: string;
  name: string;
  repoDir: string;
  addedAt: string;
  updatedAt: string;
}

interface FleetRegistryFile {
  agents: RegisteredAgentEntry[];
  removed?: string[];
}

export interface FleetAgentSummary {
  runtime: RunStatus;
  slug: string;
  name: string;
  repoDir: string;
  paused: boolean;
  cli: string;
  mode: string;
  schedule: string;
  platform: string;
  hostSummary: string;
  monthlyInfraUsd: number;
  effectiveMonthlyUsd: number;
  coHostedAgentsCount: number;
}

function resolveHomeDir(homeDir?: string): string {
  if (homeDir?.trim()) return path.resolve(homeDir.trim());
  if (process.env.LIFTOFF_HOME_DIR?.trim()) return path.resolve(process.env.LIFTOFF_HOME_DIR.trim());
  return path.resolve(os.homedir());
}

function registryFilePath(homeDir?: string): string {
  if (process.env.LIFTOFF_REGISTRY_PATH?.trim()) {
    return path.resolve(process.env.LIFTOFF_REGISTRY_PATH.trim());
  }
  const baseHome = resolveHomeDir(homeDir);
  return path.join(baseHome, ".liftoff", "agents.json");
}

function identity(dir: string) {
  return fs.existsSync(dir) ? fs.realpathSync(dir) : path.resolve(dir);
}

function isEntry(entry: unknown): entry is RegisteredAgentEntry {
  return !!entry && typeof entry === "object" &&
    "repoDir" in entry && typeof entry.repoDir === "string" && path.isAbsolute(entry.repoDir) &&
    "slug" in entry && typeof entry.slug === "string" && "name" in entry && typeof entry.name === "string" &&
    "addedAt" in entry && typeof entry.addedAt === "string" && "updatedAt" in entry && typeof entry.updatedAt === "string";
}

function loadRegistry(homeDir?: string): FleetRegistryFile {
  const p = registryFilePath(homeDir);
  if (!fs.existsSync(p)) return { agents: [] };
  const error = "Cannot read the fleet registry. Restore agents.json before making changes.";
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(p, "utf8"));
    if (!parsed || typeof parsed !== "object" || !("agents" in parsed) || !Array.isArray(parsed.agents) ||
        !parsed.agents.every(isEntry)) throw new Error(error);
    const removed = "removed" in parsed ? parsed.removed : [];
    if (!Array.isArray(removed) || !removed.every(dir => typeof dir === "string" && path.isAbsolute(dir))) throw new Error(error);
    return { agents: parsed.agents, removed };
  } catch {
    throw new Error(error);
  }
}

function saveRegistry(reg: FleetRegistryFile, homeDir?: string): void {
  const p = registryFilePath(homeDir);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const temp = p + "." + process.pid + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(reg, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(temp, p);
}

export function registerAgentDirectory(repoDir: string, homeDir?: string): RegisteredAgentEntry {
  const absDir = path.resolve(repoDir);
  const cfgPath = path.join(absDir, "agent.config.env");
  const exPath = path.join(absDir, "agent.config.env.example");
  const raw = fs.existsSync(cfgPath)
    ? fs.readFileSync(cfgPath, "utf8")
    : fs.existsSync(exPath)
      ? fs.readFileSync(exPath, "utf8")
      : "";
  const map = parseEnvFileContent(raw);
  const slug = (map.AGENT_SLUG || path.basename(absDir) || "my-agent").trim();
  const name = (map.AGENT_NAME || slug).trim();
  const nowIso = new Date().toISOString();

  const reg = loadRegistry(homeDir);
  reg.removed = reg.removed?.filter(dir => identity(dir) !== identity(absDir));
  const existingIdx = reg.agents.findIndex(
    (a) => identity(a.repoDir) === identity(absDir),
  );
  const entry: RegisteredAgentEntry = {
    slug,
    name,
    repoDir: absDir,
    addedAt: existingIdx >= 0 ? reg.agents[existingIdx]!.addedAt : nowIso,
    updatedAt: nowIso,
  };
  if (existingIdx >= 0) {
    reg.agents[existingIdx] = entry;
  } else {
    reg.agents.push(entry);
  }
  saveRegistry(reg, homeDir);
  return entry;
}

/**
 * Discovers all local & cloud-configured LiftOff agents across:
 *   1. Explicit registry (`~/.liftoff/agents.json`)
 *   2. `~/CloudAgents/*`
 *   3. Current working directory (if it contains `agent.config.env` or `agent.config.env.example`)
 */
export function discoverFleetDirectories(options?: {
  cwd?: string;
  homeDir?: string;
  includeCwd?: boolean;
  includeRemoved?: boolean;
}): string[] {
  const homeDir = resolveHomeDir(options?.homeDir);
  const found = new Set<string>();

  const reg = loadRegistry(homeDir);
  for (const item of reg.agents) {
    if (fs.existsSync(item.repoDir)) {
      found.add(path.resolve(item.repoDir));
    }
  }

  const cloudAgentsRoot = path.join(homeDir, "CloudAgents");
  if (fs.existsSync(cloudAgentsRoot)) {
    for (const entry of fs.readdirSync(cloudAgentsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const candidate = path.join(cloudAgentsRoot, entry.name);
      if (
        fs.existsSync(path.join(candidate, "agent.config.env")) ||
        fs.existsSync(path.join(candidate, "agent.config.env.example"))
      ) {
        found.add(path.resolve(candidate));
      }
    }
  }

  if (options?.includeCwd !== false) {
    const cwd = path.resolve(options?.cwd ?? process.cwd());
    if (
      fs.existsSync(path.join(cwd, "agent.config.env")) ||
      (fs.existsSync(path.join(cwd, "agent.config.env.example")) &&
        fs.existsSync(path.join(cwd, "src", "cli.ts")))
    ) {
      found.add(cwd);
    }
  }

  if (options?.includeRemoved) {
    for (const dir of reg.removed ?? []) if (fs.existsSync(dir)) found.add(dir);
  }
  const hidden = new Set(options?.includeRemoved ? [] : reg.removed?.map(identity));
  const distinct = new Map<string, string>();
  for (const dir of found) {
    const id = identity(dir);
    if (!hidden.has(id) && !distinct.has(id)) distinct.set(id, dir);
  }
  return [...distinct.values()];
}

export function listFleetAgents(options?: {
  cwd?: string;
  homeDir?: string;
  includeCwd?: boolean;
  probeLive?: boolean;
}): {
  agents: FleetAgentSummary[];
  costReport: FleetInfraCostReport;
} {
  const dirs = discoverFleetDirectories(options);
  const costReport = estimateFleetInfraCost(dirs, { probeLive: options?.probeLive });

  const summaries: FleetAgentSummary[] = costReport.agents.map((ag) => {
    const cfgPath = path.join(ag.repoDir, "agent.config.env");
    const exPath = path.join(ag.repoDir, "agent.config.env.example");
    const map = fs.existsSync(cfgPath)
      ? parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"))
      : fs.existsSync(exPath)
        ? parseEnvFileContent(fs.readFileSync(exPath, "utf8"))
        : {};

    return {
      slug: ag.slug,
      name: ag.name,
      repoDir: ag.repoDir,
      paused: ag.paused,
      runtime: readRunStatus(ag.repoDir, map, ag.paused, !["local", "docker"].includes(ag.platform)),
      cli: map.AGENT_CLI || "claude",
      mode: map.AGENT_MODE || "hybrid",
      schedule: map.AGENT_SCHEDULE || map.AGENT_SCHEDULE_ONCALENDAR || "daily",
      platform: ag.platform,
      hostSummary: ag.hostSummary,
      monthlyInfraUsd: ag.standaloneMonthlyUsd,
      effectiveMonthlyUsd: ag.effectiveMonthlyUsd,
      coHostedAgentsCount: ag.coHostedAgentsCount,
    };
  });

  return { agents: summaries, costReport };
}

function upsertEnvKeyInFile(filePath: string, key: string, value: string): void {
  let content = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
  const safeVal = value.replace(/"/g, "'");
  const regex = new RegExp(`^${key}=.*$`, "m");
  if (regex.test(content)) {
    content = content.replace(regex, `${key}="${safeVal}"`);
  } else {
    content = content.trimEnd() + `\n${key}="${safeVal}"\n`;
  }
  fs.writeFileSync(filePath, content, "utf8");
}

export interface AddFleetAgentInput {
  name: string;
  destDir?: string;
  cli?: CliProvider;
  mode?: AgentExecutionMode;
  schedule?: string;
  timezone?: string;
  shareHostFromDir?: string;
  homeDir?: string;
  templateRoot?: string;
}

/**
 * Scaffolds and registers a brand-new autonomous agent (`~/CloudAgents/<slug>`), optionally
 * inheriting an existing agent's VPS / GCP host so multiple agents run at $0 extra infra cost!
 */
export function addFleetAgent(input: AddFleetAgentInput): {
  slug: string;
  name: string;
  destDir: string;
  sharedHostSummary?: string;
  costEstimate: AgentInfraCostReport;
} {
  const homeDir = resolveHomeDir(input.homeDir);
  const slug = slugifyAgentName(input.name);
  const targetDir = path.resolve(input.destDir ?? path.join(homeDir, "CloudAgents", slug));

  if (fs.existsSync(path.join(targetDir, "agent.config.env"))) {
    throw new Error(`Agent project already exists at ${targetDir}. Choose another name or folder.`);
  }

  scaffoldAgentProject(targetDir, { templateRoot: input.templateRoot, initEnvFiles: true });

  const cfgPath = path.join(targetDir, "agent.config.env");
  const tz = input.timezone ?? "America/New_York";
  const schedulePhrase = input.schedule ?? "weekdays at 8:00am";
  const parsedSchedule = parseHumanSchedule(schedulePhrase, tz);

  upsertEnvKeyInFile(cfgPath, "AGENT_SLUG", slug);
  upsertEnvKeyInFile(cfgPath, "AGENT_NAME", input.name.trim());
  upsertEnvKeyInFile(cfgPath, "AGENT_PAUSED", "false");
  upsertEnvKeyInFile(cfgPath, "AGENT_TIMEZONE", tz);
  if (input.cli) upsertEnvKeyInFile(cfgPath, "AGENT_CLI", input.cli);
  if (input.mode) upsertEnvKeyInFile(cfgPath, "AGENT_MODE", input.mode);
  upsertEnvKeyInFile(cfgPath, "AGENT_SCHEDULE", schedulePhrase);
  upsertEnvKeyInFile(cfgPath, "AGENT_SCHEDULE_ONCALENDAR", parsedSchedule.onCalendar);

  let sharedHostSummary: string | undefined;
  if (input.shareHostFromDir) {
    const donorCfgPath = path.join(path.resolve(input.shareHostFromDir), "agent.config.env");
    if (fs.existsSync(donorCfgPath)) {
      const donor = parseEnvFileContent(fs.readFileSync(donorCfgPath, "utf8"));
      const existingFleet = discoverFleetDirectories({ homeDir, includeCwd: true });
      const nextPort = String(8080 + existingFleet.length);
      upsertEnvKeyInFile(cfgPath, "PORT", nextPort);

      if (donor.DEPLOY_TARGET) upsertEnvKeyInFile(cfgPath, "DEPLOY_TARGET", donor.DEPLOY_TARGET);
      if (donor.DEPLOY_SSH_HOST) {
        upsertEnvKeyInFile(cfgPath, "DEPLOY_SSH_HOST", donor.DEPLOY_SSH_HOST);
        if (donor.VPS_PROVIDER) upsertEnvKeyInFile(cfgPath, "VPS_PROVIDER", donor.VPS_PROVIDER);
        if (donor.INFRA_MONTHLY_COST_USD) {
          upsertEnvKeyInFile(cfgPath, "INFRA_MONTHLY_COST_USD", donor.INFRA_MONTHLY_COST_USD);
        }
        sharedHostSummary = `Co-hosted on ${donor.DEPLOY_SSH_HOST} (port ${nextPort}): $0.00/mo extra server cost`;
      } else if (donor.GCP_PROJECT_ID && donor.GCP_PROJECT_ID !== "your-gcp-project-id") {
        const donorSlug = (donor.AGENT_SLUG || "my-agent").trim();
        const donorVm = (donor.GCE_INSTANCE_NAME || `${donorSlug}-runner`).trim();
        upsertEnvKeyInFile(cfgPath, "GCP_PROJECT_ID", donor.GCP_PROJECT_ID);
        if (donor.GCP_REGION) upsertEnvKeyInFile(cfgPath, "GCP_REGION", donor.GCP_REGION);
        if (donor.GCP_ZONE) upsertEnvKeyInFile(cfgPath, "GCP_ZONE", donor.GCP_ZONE);
        if (donor.GCE_MACHINE_TYPE) {
          upsertEnvKeyInFile(cfgPath, "GCE_MACHINE_TYPE", donor.GCE_MACHINE_TYPE);
        }
        upsertEnvKeyInFile(cfgPath, "GCE_INSTANCE_NAME", donorVm);
        upsertEnvKeyInFile(cfgPath, "STORAGE_BACKEND", "gcs");
        upsertEnvKeyInFile(cfgPath, "GCS_BUCKET", `${donor.GCP_PROJECT_ID}-${slug}`);
        sharedHostSummary = `Co-hosted on GCP VM ${donorVm} (${donor.GCP_PROJECT_ID}): $0.00/mo extra VM cost`;
      }
    }
  }

  registerAgentDirectory(targetDir, homeDir);
  const fleetCost = estimateFleetInfraCost(discoverFleetDirectories({ homeDir, includeCwd: true }));
  const thisCost =
    fleetCost.agents.find((a) => path.resolve(a.repoDir) === targetDir) ?? fleetCost.agents[0]!;

  return {
    slug,
    name: input.name.trim(),
    destDir: targetDir,
    sharedHostSummary,
    costEstimate: thisCost,
  };
}

export function resolveFleetAgentDir(
  slugOrPath: string | undefined,
  options?: { cwd?: string; homeDir?: string; allowArbitraryDirectory?: boolean },
): string {
  const cwd = path.resolve(options?.cwd ?? process.cwd());
  if (!slugOrPath?.trim()) {
    return cwd;
  }
  const clean = slugOrPath.trim();
  const allowArbitrary = options?.allowArbitraryDirectory !== false;
  if (allowArbitrary && fs.existsSync(clean) && fs.statSync(clean).isDirectory()) {
    return path.resolve(clean);
  }

  const dirs = discoverFleetDirectories({ cwd, homeDir: options?.homeDir, includeCwd: true });
  const resolvedCandidate = allowArbitrary ? undefined : path.resolve(cwd, clean);
  for (const dir of dirs) {
    const resolvedDir = path.resolve(dir);
    if (resolvedCandidate && resolvedCandidate === resolvedDir) {
      return resolvedDir;
    }
    const cfgPath = path.join(dir, "agent.config.env");
    const map = fs.existsSync(cfgPath)
      ? parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"))
      : {};
    if (map.AGENT_SLUG === clean || path.basename(dir) === clean) {
      return dir;
    }
  }
  if (!allowArbitrary && (clean.includes("/") || clean.includes("\\") || clean.includes(".."))) {
    throw new Error(
      `Blocked unregistered agent directory path "${clean}" over remote MCP transport.`,
    );
  }
  throw new Error(
    `Could not find agent "${clean}". Run \`liftoff agents list\` to see registered agents.`,
  );
}

function tryRemoteExec(cmd: string, args: string[], timeoutMs = 25_000): boolean {
  try {
    execFileSync(cmd, args, { stdio: ["ignore", "pipe", "pipe"], timeout: timeoutMs });
    return true;
  } catch {
    return false;
  }
}

/**
 * Pauses or resumes an agent locally (`AGENT_PAUSED="true"|"false"`) AND in the cloud
 * (disabling systemd timers on SSH VPS, or stopping an unshared GCE VM so compute drops to $0/mo!).
 */
export function setAgentPausedState(
  slugOrPath: string | undefined,
  paused: boolean,
  options?: {
    cwd?: string;
    homeDir?: string;
    applyCloud?: boolean;
    stopGcpVm?: boolean;
  },
): {
  slug: string;
  repoDir: string;
  paused: boolean;
  cloudActionTaken: string;
} {
  const repoDir = resolveFleetAgentDir(slugOrPath, options);
  const cfgPath = path.join(repoDir, "agent.config.env");
  if (!fs.existsSync(cfgPath)) {
    const exPath = path.join(repoDir, "agent.config.env.example");
    if (fs.existsSync(exPath)) fs.copyFileSync(exPath, cfgPath);
  }

  upsertEnvKeyInFile(cfgPath, "AGENT_PAUSED", paused ? "true" : "false");
  const entry = registerAgentDirectory(repoDir, options?.homeDir);

  const map = parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"));
  const slug = entry.slug;
  let cloudActionTaken = "Updated local AGENT_PAUSED flag";

  if (options?.applyCloud !== false) {
    const sshHost = (map.DEPLOY_SSH_HOST || "").trim();
    const gcpProject = (map.GCP_PROJECT_ID || "").trim();
    const hasRealGcp = Boolean(gcpProject && gcpProject !== "your-gcp-project-id");

    if (sshHost) {
      const systemctlCmd = paused
        ? `sudo systemctl disable --now ${slug}-run.timer ${slug}-trigger-watcher.service 2>/dev/null || true`
        : `sudo systemctl enable --now ${slug}-run.timer ${slug}-trigger-watcher.service 2>/dev/null || true`;
      const ok = tryRemoteExec("ssh", ["-o", "BatchMode=yes", sshHost, systemctlCmd]);
      cloudActionTaken = ok
        ? `${paused ? "Paused" : "Resumed"} systemd timer on ${sshHost}`
        : `Updated local config (SSH host ${sshHost} not reachable right now)`;
    } else if (hasRealGcp) {
      const region = (map.GCP_REGION || "us-east1").trim();
      const zone = (map.GCP_ZONE || `${region}-b`).trim();
      const vmName = (map.GCE_INSTANCE_NAME || `${slug}-runner`).trim();

      // Check if any OTHER active (unpaused) agent in the fleet shares this GCP VM
      const allFleet = listFleetAgents({
        cwd: options?.cwd,
        homeDir: options?.homeDir,
        includeCwd: true,
      }).agents;
      const otherActiveOnSameVm = allFleet.some(
        (other) =>
          other.slug !== slug &&
          !other.paused &&
          other.hostSummary.includes(`(${vmName},`),
      );

      if (paused) {
        if (options?.stopGcpVm !== false && !otherActiveOnSameVm) {
          const stopped = tryRemoteExec(
            "gcloud",
            ["compute", "instances", "stop", vmName, `--project=${gcpProject}`, `--zone=${zone}`, "--quiet"],
            60_000,
          );
          cloudActionTaken = stopped
            ? `Stopped GCE VM ${vmName} ($0.00/mo compute while paused; SQLite & secrets preserved)`
            : `Updated local config (GCP VM ${vmName} not provisioned or unreachable)`;
        } else {
          const timerPaused = tryRemoteExec("gcloud", [
            "compute",
            "ssh",
            vmName,
            `--project=${gcpProject}`,
            `--zone=${zone}`,
            `--command=sudo systemctl disable --now ${slug}-run.timer ${slug}-trigger-watcher.service || true`,
          ]);
          cloudActionTaken = timerPaused
            ? `Paused ${slug}-run.timer on shared VM ${vmName} (kept VM running for co-hosted agents)`
            : `Updated local config for ${slug}`;
        }
      } else {
        tryRemoteExec(
          "gcloud",
          ["compute", "instances", "start", vmName, `--project=${gcpProject}`, `--zone=${zone}`, "--quiet"],
          60_000,
        );
        const resumed = tryRemoteExec("gcloud", [
          "compute",
          "ssh",
          vmName,
          `--project=${gcpProject}`,
          `--zone=${zone}`,
          `--command=sudo systemctl enable --now ${slug}-run.timer ${slug}-trigger-watcher.service || true`,
        ]);
        cloudActionTaken = resumed
          ? `Started ${vmName} and resumed ${slug}-run.timer on GCP`
          : `Marked ${slug} active locally`;
      }
    }
  }

  return {
    slug,
    repoDir,
    paused,
    cloudActionTaken,
  };
}

export function removeFleetAgent(
  slugOrPath: string,
  options?: {
    cwd?: string;
    homeDir?: string;
    decommissionCloud?: boolean;
    purgeLocal?: boolean;
  },
): {
  slug: string;
  removedRepoDir: string;
  cloudDecommissioned: string;
  localDeleted: boolean;
} {
  if (options?.decommissionCloud) throw new Error("Use liftoff offboard to review the exact server before deleting it.");
  const dirs = discoverFleetDirectories(options);
  const matches = dirs.filter(dir => {
    if (path.isAbsolute(slugOrPath)) return identity(dir) === identity(slugOrPath);
    const file = path.join(dir, "agent.config.env");
    return path.basename(dir) === slugOrPath ||
      (fs.existsSync(file) && parseEnvFileContent(fs.readFileSync(file, "utf8")).AGENT_SLUG === slugOrPath);
  });
  if (!slugOrPath.trim() || matches.length !== 1 || !matches[0]) throw new Error("Select one registered agent by its full folder path in liftoff offboard.");
  const repoDir = matches[0];
  const templateRoot = path.resolve(resolvePackageRoot());
  if (options?.purgeLocal && identity(repoDir) === identity(templateRoot)) {
    throw new Error("Refusing to delete the LiftOff starter template directory itself.");
  }

  const cfgPath = path.join(repoDir, "agent.config.env");
  const map = fs.existsSync(cfgPath)
    ? parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"))
    : {};
  const slug = (map.AGENT_SLUG || path.basename(repoDir)).trim();

  const cloudDecommissioned = "Skipped cloud teardown";
  const reg = loadRegistry(options?.homeDir);
  reg.agents = reg.agents.filter(a => identity(a.repoDir) !== identity(repoDir));
  if (!options?.purgeLocal) reg.removed = [...new Set([...(reg.removed ?? []), repoDir])];
  saveRegistry(reg, options?.homeDir);

  let localDeleted = false;
  if (options?.purgeLocal && fs.existsSync(repoDir)) {
    fs.rmSync(repoDir, { recursive: true, force: true });
    localDeleted = true;
  }

  return {
    slug,
    removedRepoDir: repoDir,
    cloudDecommissioned,
    localDeleted,
  };
}
